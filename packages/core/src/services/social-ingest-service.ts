import { createHash } from 'node:crypto';

import {
  SocialCaptureRecordSchema,
  type JsonObject,
  type JsonValue,
  type SocialCaptureRecord,
  type SocialPost,
  type SocialSignalSubjectType,
} from '@product-scout/contracts';
import { parseZeeschuimerNdjson } from '@product-scout/data-engine';
import {
  EvidenceRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostListingRepository,
  SocialPostRepository,
  SocialSignalRepository,
  type DatabaseHandle,
  type EvidenceInput,
  type SocialLinkMethod,
  type SocialMentionType,
  type SocialSignalRecord,
  type UpsertSocialPostInput,
} from '@product-scout/database';
import { computeSocialSignals, type SocialMetricSnapshot } from '@product-scout/intelligence';
import { AppError, newId } from '@product-scout/shared';

/**
 * Social ingestion for user-assisted exports.
 *
 * Zeeschuimer NDJSON is parsed into `SocialCaptureRecord`s, then normalized,
 * deduplicated, evidenced and (optionally) scored without going through the
 * listing `runDataPipeline`. The listing pipeline expects prices, sellers and
 * reviews; social posts have none of those, so reusing it would fabricate
 * columns and mix comment/thread data into the marketplace tables.
 *
 * Idempotency is enforced by the storage layer:
 * - posts use `(platform, external_id)`;
 * - metric snapshots use `(post_id, observed_at)`;
 * - evidence ids are derived from platform, external id, field and observation
 *   time, so replaying the same copy of a file inserts nothing new.
 */

/** Provider recorded for every Zeeschuimer-derived run. */
export const SOCIAL_INGEST_PROVIDER = 'zeeschuimer';

/** How the data left the platform; Zeeschuimer exports are user-assisted. */
export const SOCIAL_INGEST_ACCESS_METHOD = 'user-assisted';

/** Methodology attached to every evidence row created from an import. */
export const SOCIAL_EVIDENCE_METHODOLOGY = 'zeeschuimer-ndjson-v1';

const SOCIAL_EVIDENCE_SOURCE_TYPE = 'user_provided';
const SOCIAL_INGEST_KIND = 'zeeschuimer-import';
const MAX_RUN_WARNINGS = 50;
const MAX_RUN_ERRORS = 100;
const MAX_EVIDENCE_VALUE_CHARS = 2_000;
const PROGRESS_UPDATE_EVERY = 50;

export interface SocialSignalSubject {
  type: SocialSignalSubjectType;
  id: string;
}

export interface SocialIngestWindow {
  from: string;
  to: string;
}

/** One post ↔ listing match produced by a pluggable resolver. */
export interface SocialProductLinkCandidate {
  listingId: string;
  mentionType?: SocialMentionType;
  method?: SocialLinkMethod;
  confidence?: number;
}

export interface SocialProductLinkInput {
  record: SocialCaptureRecord;
  postId: string;
}

/**
 * Default stage hook for product matching. The v1 importer only stores the
 * captured product links in `social_posts.attributes_json`; wiring a fuzzy or
 * URL resolver is a later task.
 */
export type SocialProductLinkResolver = (
  input: SocialProductLinkInput,
) => readonly SocialProductLinkCandidate[] | Promise<readonly SocialProductLinkCandidate[]>;

export interface SocialIngestRunOptions {
  /** Explicit run id; defaults to the injected id generator. */
  runId?: string;
  /** Search term, hashtag or file description recorded on the run. */
  query?: string;
  /** When present, signals are computed and stored for this subject. */
  subject?: SocialSignalSubject;
  /** Observation window; defaults to the captured-at span of the imported records. */
  window?: SocialIngestWindow;
}

export interface ImportZeeschuimerInput extends SocialIngestRunOptions {
  ndjson: string | AsyncIterable<string>;
  /** Keep a bounded platform payload on each parsed record. */
  includeRaw?: boolean;
}

export interface SocialIngestError {
  code: string;
  message: string;
  line?: number;
  platform?: string;
  externalId?: string;
}

export type SocialIngestStatus = 'completed' | 'partial' | 'failed';

export interface SocialIngestResult {
  runId: string;
  status: SocialIngestStatus;
  recordCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  warnings: string[];
  errors: SocialIngestError[];
  postIds: string[];
  signals: SocialSignalRecord[];
}

export interface ComputeAndStoreSignalsInput {
  subject: SocialSignalSubject;
  posts: readonly SocialPost[];
  /** Evidence id keyed by post id, as attached by the ingest stages. */
  evidenceByPostId?: Readonly<Record<string, string>>;
  snapshots?: readonly SocialMetricSnapshot[];
  window: SocialIngestWindow;
  /** Defaults to the service clock. */
  now?: string;
  /** Minimum posts before a signal receives a score. */
  minSampleSize?: number;
  /** Receives skipped-signal and other non-fatal messages. */
  onWarning?: (message: string) => void;
}

export interface SocialIngestRepositories {
  posts: SocialPostRepository;
  comments: SocialCommentRepository;
  metrics: SocialMetricRepository;
  postListings: SocialPostListingRepository;
  signals: SocialSignalRepository;
  runs: SocialIngestRunRepository;
  evidence: EvidenceRepository;
}

export interface SocialIngestServiceOptions {
  database: DatabaseHandle;
  /** Reuse container-owned repositories instead of constructing new ones. */
  repositories?: Partial<SocialIngestRepositories>;
  /** Optional product-link stage; defaults to a no-op. */
  productLinkResolver?: SocialProductLinkResolver;
  now?: () => Date;
  createId?: () => string;
}

interface RunImportParams {
  runId?: string;
  records: SocialCaptureRecord[];
  parseErrors: SocialIngestError[];
  /** Non-blank input lines, including lines that failed to parse. */
  recordCount: number;
  warnings: string[];
  fileHash?: string;
  query?: string;
  subject?: SocialSignalSubject;
  window?: SocialIngestWindow;
}

interface ProcessedRecord {
  postId: string;
  post: SocialPost;
  evidenceId: string;
  imported: boolean;
  updated: boolean;
  snapshot?: SocialMetricSnapshot;
}

const NO_PRODUCT_LINKS: SocialProductLinkResolver = () => [];

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function postIdFor(platform: string, externalId: string): string {
  return `social-post-${sha256(`${platform}\u0000${externalId}`).slice(0, 32)}`;
}

function metricIdFor(postId: string, observedAt: string): string {
  return `social-metric-${sha256(`${postId}\u0000${observedAt}`).slice(0, 32)}`;
}

function evidenceIdFor(
  platform: string,
  externalId: string,
  fieldPath: string,
  observedAt: string,
): string {
  const digest = sha256(`${platform}\u0000${externalId}\u0000${fieldPath}\u0000${observedAt}`);
  return `evidence-social-${digest.slice(0, 32)}`;
}

function boundedEvidenceValue(value: string): string {
  return value.length <= MAX_EVIDENCE_VALUE_CHARS
    ? value
    : value.slice(0, MAX_EVIDENCE_VALUE_CHARS);
}

function contentHashFor(record: SocialCaptureRecord): string | undefined {
  if (record.title === undefined && record.text === undefined) {
    return undefined;
  }
  return sha256(`${record.title ?? ''}\u0000${record.text ?? ''}`);
}

function postAttributes(record: SocialCaptureRecord): JsonObject | undefined {
  const productLinks = record.productLinks;
  const hasLinks = productLinks !== undefined && productLinks.length > 0;
  if (!hasLinks && record.attributes === undefined) {
    return undefined;
  }
  return {
    ...record.attributes,
    ...(hasLinks ? { productLinks } : {}),
  };
}

function buildEvidence(record: SocialCaptureRecord): EvidenceInput[] {
  const observedAt = record.provenance.capturedAt;
  const sourceId = `${record.platform}:${record.externalId}`;
  const metadata: JsonObject = {
    platform: record.platform,
    provider: record.provenance.provider,
    accessMethod: record.provenance.accessMethod,
  };

  const entries: EvidenceInput[] = [];
  const push = (fieldPath: string, normalizedValue: string | undefined): void => {
    if (normalizedValue === undefined) {
      return;
    }
    entries.push({
      id: evidenceIdFor(record.platform, record.externalId, fieldPath, observedAt),
      sourceType: SOCIAL_EVIDENCE_SOURCE_TYPE,
      sourceId,
      sourceUrl: record.url,
      observedAt,
      collectedAt: observedAt,
      fieldPath,
      normalizedValue: boundedEvidenceValue(normalizedValue),
      methodology: SOCIAL_EVIDENCE_METHODOLOGY,
      metadata,
    });
  };

  push('title', record.title);
  push('text', record.text);
  push('url', record.url);
  push('publishedAt', record.publishedAt);

  if (record.metrics !== undefined && Object.keys(record.metrics).length > 0) {
    push('metrics', JSON.stringify(record.metrics));
  }

  return entries;
}

function toSocialPost(
  record: SocialCaptureRecord,
  postId: string,
  attributes: JsonObject,
): SocialPost {
  return {
    id: postId,
    platform: record.platform,
    externalId: record.externalId,
    kind: record.kind,
    url: record.url,
    ...(record.title === undefined ? {} : { title: record.title }),
    ...(record.text === undefined ? {} : { text: record.text }),
    ...(record.language === undefined ? {} : { language: record.language }),
    ...(record.author === undefined
      ? {}
      : { author: { platform: record.platform, ...record.author } }),
    hashtags: record.hashtags ?? [],
    mentions: record.mentions ?? [],
    media: record.media ?? [],
    productLinks: record.productLinks ?? [],
    engagement: record.metrics ?? {},
    ...(record.publishedAt === undefined ? {} : { publishedAt: record.publishedAt }),
    provenance: {
      accessMethod: record.provenance.accessMethod,
      providerId: record.provenance.provider,
      sourceUrl: record.provenance.sourceUrl,
      ...(record.provenance.authState === undefined
        ? {}
        : { authState: record.provenance.authState }),
      collectedAt: record.provenance.capturedAt,
    },
    qualityFlags: [],
    attributes,
  };
}

function hasMetrics(record: SocialCaptureRecord): boolean {
  return record.metrics !== undefined && Object.keys(record.metrics).length > 0;
}

function deriveWindow(records: readonly SocialCaptureRecord[]): SocialIngestWindow | undefined {
  let from: string | undefined;
  let to: string | undefined;
  for (const record of records) {
    const capturedAt = record.provenance.capturedAt;
    if (from === undefined || capturedAt < from) {
      from = capturedAt;
    }
    if (to === undefined || capturedAt > to) {
      to = capturedAt;
    }
  }
  return from === undefined || to === undefined ? undefined : { from, to };
}

function resolveStatus(
  recordCount: number,
  successCount: number,
  errorCount: number,
): SocialIngestStatus {
  if (errorCount > 0) {
    return successCount > 0 ? 'partial' : 'failed';
  }
  return recordCount === 0 ? 'failed' : 'completed';
}

function errorToJson(error: SocialIngestError): JsonObject {
  const json: JsonObject = { code: error.code, message: error.message };
  if (error.line !== undefined) {
    json.line = error.line;
  }
  if (error.platform !== undefined) {
    json.platform = error.platform;
  }
  if (error.externalId !== undefined) {
    json.externalId = error.externalId;
  }
  return json;
}

function asWarningJson(warnings: readonly string[]): JsonValue[] {
  return warnings.slice(0, MAX_RUN_WARNINGS);
}

function asErrorJson(errors: readonly SocialIngestError[]): JsonValue[] {
  return errors.slice(0, MAX_RUN_ERRORS).map(errorToJson);
}

function clampConfidence(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 0.8;
  }
  return Math.max(0, Math.min(1, value));
}

function describeValidationFailure(record: SocialCaptureRecord): string {
  const parsed = SocialCaptureRecordSchema.safeParse(record);
  if (parsed.success) {
    return 'record is valid';
  }
  const fields = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))]
    .filter((field) => field.length > 0)
    .slice(0, 10)
    .join(', ');
  return fields.length === 0
    ? 'record failed contract validation'
    : `record failed contract validation (${fields})`;
}

export class SocialIngestService {
  private readonly posts: SocialPostRepository;
  private readonly comments: SocialCommentRepository;
  private readonly metrics: SocialMetricRepository;
  private readonly postListings: SocialPostListingRepository;
  private readonly signals: SocialSignalRepository;
  private readonly runs: SocialIngestRunRepository;
  private readonly evidence: EvidenceRepository;
  private readonly productLinkResolver: SocialProductLinkResolver;
  private readonly now: () => Date;
  private readonly createId: () => string;

  constructor(options: SocialIngestServiceOptions) {
    this.posts = options.repositories?.posts ?? new SocialPostRepository(options.database.db);
    this.comments =
      options.repositories?.comments ?? new SocialCommentRepository(options.database.db);
    this.metrics = options.repositories?.metrics ?? new SocialMetricRepository(options.database.db);
    this.postListings =
      options.repositories?.postListings ?? new SocialPostListingRepository(options.database.db);
    this.signals = options.repositories?.signals ?? new SocialSignalRepository(options.database.db);
    this.runs = options.repositories?.runs ?? new SocialIngestRunRepository(options.database.db);
    this.evidence = options.repositories?.evidence ?? new EvidenceRepository(options.database.db);
    this.productLinkResolver = options.productLinkResolver ?? NO_PRODUCT_LINKS;
    this.now = options.now ?? (() => new Date());
    this.createId = options.createId ?? newId;
  }

  private timestamp(): string {
    return this.now().toISOString();
  }

  /**
   * Imports a Zeeschuimer NDJSON export.
   *
   * The SHA-256 file hash is computed while the parser streams, so a large
   * export is never buffered twice and a run stays auditable/replayable.
   * Parsing failures are recorded per line and never abort the remaining lines.
   */
  async importZeeschuimer(input: ImportZeeschuimerInput): Promise<SocialIngestResult> {
    const hash = createHash('sha256');
    const ndjson = input.ndjson;
    let source: string | AsyncIterable<string>;

    if (typeof ndjson === 'string') {
      hash.update(ndjson);
      source = ndjson;
    } else {
      source = (async function* tap(): AsyncGenerator<string> {
        for await (const chunk of ndjson) {
          hash.update(chunk);
          yield chunk;
        }
      })();
    }

    const records: SocialCaptureRecord[] = [];
    const errors: SocialIngestError[] = [];
    const warnings: string[] = [];
    let recordCount = 0;

    for await (const result of parseZeeschuimerNdjson(
      source,
      input.includeRaw === true ? { includeRaw: true } : {},
    )) {
      recordCount += 1;
      if (result.ok) {
        records.push(result.record);
        for (const warning of result.warnings) {
          warnings.push(`line ${result.line}: ${warning.message}`);
        }
      } else {
        errors.push({
          code: result.code,
          message: result.message,
          line: result.line,
        });
      }
    }

    return this.runImport({
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      records,
      parseErrors: errors,
      recordCount,
      warnings,
      fileHash: hash.digest('hex'),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.subject === undefined ? {} : { subject: input.subject }),
      ...(input.window === undefined ? {} : { window: input.window }),
    });
  }

  /**
   * Ingests records that are already mapped to the capture contract.
   *
   * Use this for extension batches or tests; both paths share the same
   * normalize → post → metrics → comments → product links → evidence → signals
   * stages and the same run lifecycle.
   */
  async ingestRecords(
    records: readonly SocialCaptureRecord[],
    input: SocialIngestRunOptions = {},
  ): Promise<SocialIngestResult> {
    return this.runImport({
      ...(input.runId === undefined ? {} : { runId: input.runId }),
      records: [...records],
      parseErrors: [],
      recordCount: records.length,
      warnings: [],
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.subject === undefined ? {} : { subject: input.subject }),
      ...(input.window === undefined ? {} : { window: input.window }),
    });
  }

  /**
   * Computes platform-scoped signals for a subject and persists the ones that
   * carry evidence. Signals that reference no evidence are skipped with a
   * warning: a conclusion without traceable evidence must not reach the store.
   */
  computeAndStoreSignals(input: ComputeAndStoreSignalsInput): SocialSignalRecord[] {
    if (input.posts.length === 0) {
      return [];
    }

    const signals = computeSocialSignals({
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      posts: input.posts,
      ...(input.snapshots === undefined ? {} : { snapshots: input.snapshots }),
      ...(input.evidenceByPostId === undefined ? {} : { evidenceByPostId: input.evidenceByPostId }),
      window: input.window,
      now: input.now ?? this.timestamp(),
      ...(input.minSampleSize === undefined ? {} : { minSampleSize: input.minSampleSize }),
    });

    const persistable = signals.filter((signal) => {
      if (signal.evidenceIds.length > 0) {
        return true;
      }
      input.onWarning?.(`signal ${signal.signalType} for ${signal.platform} skipped: no evidence`);
      return false;
    });
    if (persistable.length === 0) {
      return [];
    }

    const existing = new Set(
      this.signals.listBySubject(input.subject.type, input.subject.id).map((signal) => signal.id),
    );
    const inserts = persistable
      .filter((signal) => !existing.has(signal.id))
      .map((signal) => ({
        id: signal.id,
        subjectType: signal.subjectType,
        subjectId: signal.subjectId,
        platform: signal.platform,
        signalType: signal.signalType,
        ...(signal.score === undefined ? {} : { score: signal.score }),
        confidence: signal.confidence,
        sampleSize: signal.sampleSize,
        windowFrom: signal.window.from,
        windowTo: signal.window.to,
        methodology: signal.methodology,
        version: signal.version,
        computedAt: signal.computedAt,
        evidenceIds: signal.evidenceIds,
      }));

    return inserts.length === 0 ? [] : this.signals.insertMany(inserts);
  }

  private async runImport(params: RunImportParams): Promise<SocialIngestResult> {
    const errors: SocialIngestError[] = [...params.parseErrors];
    const warnings: string[] = [...params.warnings];
    const validRecords: SocialCaptureRecord[] = [];

    for (const record of params.records) {
      const parsed = SocialCaptureRecordSchema.safeParse(record);
      if (parsed.success) {
        validRecords.push(parsed.data);
      } else {
        const candidate = record as Partial<SocialCaptureRecord>;
        errors.push({
          code: 'INVALID_RECORD',
          message: describeValidationFailure(record),
          ...(typeof candidate.platform === 'string' ? { platform: candidate.platform } : {}),
          ...(typeof candidate.externalId === 'string' ? { externalId: candidate.externalId } : {}),
        });
      }
    }

    const platforms = [...new Set(validRecords.map((record) => record.platform))].sort();
    const window = params.window ?? deriveWindow(validRecords);
    const runId = params.runId ?? this.createId();

    if (this.runs.findById(runId) !== undefined) {
      throw new AppError('INVALID_INPUT', `social ingest run already exists: ${runId}`);
    }

    const startedAt = this.timestamp();
    this.runs.create({
      id: runId,
      kind: SOCIAL_INGEST_KIND,
      accessMethod: SOCIAL_INGEST_ACCESS_METHOD,
      provider: SOCIAL_INGEST_PROVIDER,
      ...(params.query === undefined ? {} : { query: params.query }),
      platforms,
      ...(window === undefined ? {} : { windowFrom: window.from, windowTo: window.to }),
      ...(params.fileHash === undefined ? {} : { fileHash: params.fileHash }),
      status: 'pending',
      startedAt,
      createdAt: startedAt,
    });
    this.runs.update(runId, { status: 'running' });

    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;
    const postIds: string[] = [];
    const postsById = new Map<string, SocialPost>();
    const evidenceByPostId: Record<string, string> = {};
    const snapshotsByKey = new Map<string, SocialMetricSnapshot>();

    let processed = 0;
    for (const record of validRecords) {
      try {
        const outcome = await this.processRecord(record, runId);
        if (outcome.imported) {
          importedCount += 1;
        } else if (outcome.updated) {
          updatedCount += 1;
        } else {
          skippedCount += 1;
        }

        postsById.set(outcome.postId, outcome.post);
        evidenceByPostId[outcome.postId] = outcome.evidenceId;
        if (!postIds.includes(outcome.postId)) {
          postIds.push(outcome.postId);
        }
        if (outcome.snapshot !== undefined) {
          snapshotsByKey.set(
            `${outcome.snapshot.postId}\u0000${outcome.snapshot.observedAt}`,
            outcome.snapshot,
          );
        }
      } catch (error) {
        errors.push({
          code: 'RECORD_FAILED',
          message: error instanceof Error ? error.message : String(error),
          platform: record.platform,
          externalId: record.externalId,
        });
      }

      processed += 1;
      if (processed % PROGRESS_UPDATE_EVERY === 0) {
        this.runs.update(runId, {
          recordCount: params.recordCount,
          importedCount,
          updatedCount,
          skippedCount,
          errorCount: errors.length,
        });
      }
    }

    let signals: SocialSignalRecord[] = [];
    if (params.subject !== undefined && postsById.size > 0) {
      if (window === undefined) {
        warnings.push('signals skipped: no observation window is available');
      } else {
        try {
          signals = this.computeAndStoreSignals({
            subject: params.subject,
            posts: [...postsById.values()],
            evidenceByPostId,
            snapshots: [...snapshotsByKey.values()],
            window,
            now: this.timestamp(),
            onWarning: (message) => warnings.push(message),
          });
        } catch (error) {
          warnings.push(
            `signals skipped: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }

    if (params.recordCount === 0) {
      errors.push({
        code: 'NO_RECORDS',
        message: 'the import contained no non-blank NDJSON lines',
      });
    }

    const successCount = importedCount + updatedCount + skippedCount;
    const status = resolveStatus(params.recordCount, successCount, errors.length);
    const completedAt = this.timestamp();

    const run = this.runs.complete(runId, {
      status,
      completedAt,
      recordCount: params.recordCount,
      importedCount,
      updatedCount,
      skippedCount,
      errorCount: errors.length,
      warnings: asWarningJson(warnings),
      errors: asErrorJson(errors),
    });
    if (run === undefined) {
      throw new AppError('INTERNAL_ERROR', `social ingest run disappeared: ${runId}`);
    }

    return {
      runId,
      status,
      recordCount: params.recordCount,
      importedCount,
      updatedCount,
      skippedCount,
      errorCount: errors.length,
      warnings: warnings.slice(0, MAX_RUN_WARNINGS),
      errors: errors.slice(0, MAX_RUN_ERRORS),
      postIds,
      signals,
    };
  }

  private async processRecord(
    record: SocialCaptureRecord,
    runId: string,
  ): Promise<ProcessedRecord> {
    const capturedAt = record.provenance.capturedAt;
    const existing = this.posts.findByPlatformExternalId(record.platform, record.externalId);
    const lastSeenAt =
      existing !== undefined && existing.lastSeenAt > capturedAt ? existing.lastSeenAt : capturedAt;
    const attributes = postAttributes(record);
    const contentHash = contentHashFor(record);
    const evidenceId = evidenceIdFor(record.platform, record.externalId, 'url', capturedAt);

    const postInput: UpsertSocialPostInput = {
      id: postIdFor(record.platform, record.externalId),
      platform: record.platform,
      externalId: record.externalId,
      kind: record.kind,
      url: record.url,
      title: record.title,
      text: record.text,
      language: record.language,
      authorExternalId: record.author?.externalId,
      authorHandle: record.author?.handle,
      authorDisplayName: record.author?.displayName,
      authorFollowerCount: record.author?.followerCount,
      lastIngestRunId: runId,
      publishedAt: record.publishedAt,
      firstSeenAt: capturedAt,
      lastSeenAt,
      contentHash,
      authState: record.provenance.authState,
      attributes,
      qualityFlags: [],
      evidenceId,
    };

    const storedPost = this.posts.upsert(postInput);

    // 2. Append a platform-native metric snapshot. The unique key makes a
    // repeated observation of the same post at the same time a no-op.
    let metricInserted = false;
    if (hasMetrics(record)) {
      const inserted = this.metrics.insertOrIgnore({
        id: metricIdFor(storedPost.id, capturedAt),
        postId: storedPost.id,
        observedAt: capturedAt,
        collectedAt: capturedAt,
        ...record.metrics,
        sourceRunId: runId,
        evidenceId: evidenceIdFor(record.platform, record.externalId, 'metrics', capturedAt),
      });
      metricInserted = inserted !== undefined;
    }

    // 3. Comments are a v1 hook: Zeeschuimer exports carry posts only.
    const commentsInserted = this.upsertComments(record, storedPost.id, runId);

    // 4. Product links. The default resolver is a no-op; the captured links
    // remain available in `attributes_json.productLinks`.
    const candidates = await this.productLinkResolver({
      record,
      postId: storedPost.id,
    });
    for (const candidate of candidates) {
      this.postListings.upsert({
        postId: storedPost.id,
        listingId: candidate.listingId,
        mentionType: candidate.mentionType ?? 'product_link',
        method: candidate.method ?? 'url',
        confidence: clampConfidence(candidate.confidence),
        evidenceId,
      });
    }

    // 5. Evidence: deterministic ids keep replays from duplicating rows.
    const evidenceInputs = buildEvidence(record);
    const insertedEvidence =
      evidenceInputs.length === 0 ? [] : this.evidence.insertMany(evidenceInputs);
    const evidenceInserted = insertedEvidence.length > 0;

    const imported = existing === undefined;
    const postChanged =
      existing !== undefined &&
      (existing.contentHash !== contentHash ||
        existing.url !== record.url ||
        existing.kind !== record.kind ||
        existing.publishedAt !== record.publishedAt);
    const updated =
      !imported && (postChanged || metricInserted || commentsInserted > 0 || evidenceInserted);

    return {
      postId: storedPost.id,
      post: toSocialPost(record, storedPost.id, attributes ?? {}),
      evidenceId,
      imported,
      updated,
      ...(hasMetrics(record)
        ? {
            snapshot: {
              postId: storedPost.id,
              observedAt: capturedAt,
              engagement: record.metrics ?? {},
            },
          }
        : {}),
    };
  }

  /**
   * Placeholder for comment ingestion.
   *
   * v1 Zeeschuimer exports contain posts only. The hook keeps the stage order
   * used by future extension batches without inventing comment rows.
   */
  private upsertComments(_record: SocialCaptureRecord, _postId: string, _runId: string): number {
    return 0;
  }
}
