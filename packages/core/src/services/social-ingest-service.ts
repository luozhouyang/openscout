import { createHash } from 'node:crypto';

import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type JsonValue,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialPlatform,
  type SocialPost,
  type SocialSignal,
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
  type DatabaseTransaction,
  type EvidenceInput,
  type InsertSocialMetricInput,
  type SocialPostRecord,
  type SocialSignalRecord,
  type UpsertSocialCommentInput,
  type UpsertSocialPostInput,
  type UpsertSocialPostListingInput,
} from '@product-scout/database';
import {
  computeCommentSignals,
  computeSocialSignals,
  type SocialMetricSnapshot,
} from '@product-scout/intelligence';
import { AppError, newId } from '@product-scout/shared';

import type {
  SocialProductLinkCandidate,
  SocialProductLinkResolver,
} from './social-product-link-resolver.ts';

export type {
  SocialProductLinkCandidate,
  SocialProductLinkInput,
  SocialProductLinkResolver,
} from './social-product-link-resolver.ts';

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
 * - evidence ids are derived from the evidence entity (post or comment),
 *   platform, external id, field and observation time, so a post and a comment
 *   with the same ids cannot collide and a replay inserts nothing new;
 * - product links use `(post_id, listing_id)`.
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

/** One extension capture batch, already parsed from the wire envelope. */
export interface SocialIngestBatchInput {
  /** Run that owns the batch; the caller creates and finalizes it. */
  runId: string;
  batchId: string;
  platform: SocialPlatform;
  records: readonly SocialCaptureRecord[];
  /** Comments captured alongside the posts; parents are resolved by external id. */
  comments?: readonly SocialCaptureComment[];
  /** Batch capture time; record provenance still carries each observation time. */
  capturedAt: string;
  pageUrl?: string;
  /** Non-fatal messages forwarded from the capture envelope. */
  warnings?: readonly string[];
}

export interface SocialIngestBatchResult {
  batchId: string;
  /** Distinct valid posts written by the batch (imported + updated + skipped). */
  postCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  /** Distinct comments written by the batch; orphans are excluded. */
  commentCount: number;
  commentsImportedCount: number;
  commentsUpdatedCount: number;
  commentsSkippedCount: number;
  errorCount: number;
  postIds: string[];
  /** Stored comment ids in upserted order. */
  commentIds: string[];
  /** URL evidence id keyed by stored post id. */
  evidenceByPostId: Record<string, string>;
  /** Product links newly written by the batch. */
  linksInserted: number;
  /** Existing product links refreshed by the batch. */
  linksUpdated: number;
  warnings: string[];
  errors: SocialIngestError[];
}

/** Grounded comment text fed to the comment pain-point signal. */
export interface SocialSignalCommentInput {
  id: string;
  text: string;
  /** Comment text evidence id; an ungrounded comment cannot support a signal. */
  evidenceId?: string | undefined;
}

export interface ComputeAndStoreSignalsInput {
  subject: SocialSignalSubject;
  posts: readonly SocialPost[];
  /**
   * Comments captured by the run. They produce the comment pain-point signal
   * on their own, so a comment-only run is valid input.
   */
  comments?: readonly SocialSignalCommentInput[];
  /**
   * Platform the comments were captured from. Required when there is no post
   * to derive it from; comment signals are platform-scoped.
   */
  platform?: SocialPlatform;
  /** Evidence id keyed by post id, as attached by the ingest stages. */
  evidenceByPostId?: Readonly<Record<string, string>>;
  snapshots?: readonly SocialMetricSnapshot[];
  window: SocialIngestWindow;
  /** Defaults to the service clock. */
  now?: string;
  /** Minimum posts/comments before a signal receives a score. */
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

interface BatchPostPlan {
  record: SocialCaptureRecord;
  existing: SocialPostRecord | undefined;
  contentHash: string | undefined;
  /** URL evidence id for this observation; also stored on the post row. */
  evidenceId: string;
  postInput: UpsertSocialPostInput;
}

interface PlannedBatchComment {
  comment: SocialCaptureComment;
  postId: string;
}

interface BatchCommentOutcome {
  commentCount: number;
  commentsImportedCount: number;
  commentsUpdatedCount: number;
  commentsSkippedCount: number;
  commentIds: string[];
  evidenceInputs: EvidenceInput[];
  warnings: string[];
  errors: SocialIngestError[];
}

interface BatchWriteOutcome {
  postCount: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  commentCount: number;
  commentsImportedCount: number;
  commentsUpdatedCount: number;
  commentsSkippedCount: number;
  postIds: string[];
  commentIds: string[];
  evidenceByPostId: Record<string, string>;
  linksInserted: number;
  linksUpdated: number;
  warnings: string[];
  errors: SocialIngestError[];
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

function commentIdFor(platform: string, externalId: string): string {
  return `social-comment-${sha256(`${platform}\u0000${externalId}`).slice(0, 32)}`;
}

type SocialEvidenceEntity = 'post' | 'comment';

/**
 * Evidence ids are namespaced by entity: a post and a comment may share an
 * external id and observation time, and they must still produce distinct rows.
 */
function evidenceIdFor(
  entity: SocialEvidenceEntity,
  platform: string,
  externalId: string,
  fieldPath: string,
  observedAt: string,
): string {
  const digest = sha256(
    `${entity}\u0000${platform}\u0000${externalId}\u0000${fieldPath}\u0000${observedAt}`,
  );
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
      id: evidenceIdFor('post', record.platform, record.externalId, fieldPath, observedAt),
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

function buildCommentEvidence(comment: SocialCaptureComment): EvidenceInput[] {
  const observedAt = comment.provenance.capturedAt;
  const sourceId = `${comment.platform}:${comment.externalId}`;
  const metadata: JsonObject = {
    platform: comment.platform,
    provider: comment.provenance.provider,
    accessMethod: comment.provenance.accessMethod,
    postExternalId: comment.postExternalId,
  };

  const entries: EvidenceInput[] = [];
  const push = (fieldPath: string, normalizedValue: string): void => {
    entries.push({
      id: evidenceIdFor('comment', comment.platform, comment.externalId, fieldPath, observedAt),
      sourceType: SOCIAL_EVIDENCE_SOURCE_TYPE,
      sourceId,
      sourceUrl: comment.provenance.sourceUrl,
      observedAt,
      collectedAt: observedAt,
      fieldPath,
      normalizedValue: boundedEvidenceValue(normalizedValue),
      methodology: SOCIAL_EVIDENCE_METHODOLOGY,
      metadata,
    });
  };

  push('text', comment.text);
  if (comment.metrics !== undefined && Object.keys(comment.metrics).length > 0) {
    push('metrics', JSON.stringify(comment.metrics));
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

function recordKey(platform: string, externalId: string): string {
  return `${platform}\u0000${externalId}`;
}

function postListingKey(postId: string, listingId: string): string {
  return `${postId}\u0000${listingId}`;
}

/**
 * Post rows only: a batch can repeat an external id, and the last copy wins at
 * the position where the key first appears, mirroring the repository's batch
 * upsert. Metrics and evidence still iterate every observation.
 */
function uniqueBatchRecords(records: readonly SocialCaptureRecord[]): SocialCaptureRecord[] {
  const byKey = new Map<string, SocialCaptureRecord>();
  for (const record of records) {
    byKey.set(recordKey(record.platform, record.externalId), record);
  }
  return [...byKey.values()];
}

/**
 * Comments repeat on replay like posts: the last copy of a key wins at the
 * position where the key first appears, mirroring the repository's batch upsert.
 */
function uniqueBatchComments(comments: readonly SocialCaptureComment[]): SocialCaptureComment[] {
  const byKey = new Map<string, SocialCaptureComment>();
  for (const comment of comments) {
    byKey.set(recordKey(comment.platform, comment.externalId), comment);
  }
  return [...byKey.values()];
}

function requireStoredPost(
  storedByKey: ReadonlyMap<string, SocialPostRecord>,
  record: SocialCaptureRecord,
): SocialPostRecord {
  const stored = storedByKey.get(recordKey(record.platform, record.externalId));
  if (stored === undefined) {
    throw new AppError(
      'INTERNAL_ERROR',
      `social post ${record.platform}/${record.externalId} was not returned by the batch upsert`,
    );
  }
  return stored;
}

function clampConfidence(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 0.8;
  }
  return Math.max(0, Math.min(1, value));
}

function describeIssues(issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>): string {
  const fields = [...new Set(issues.map((issue) => issue.path.join('.')))]
    .filter((field) => field.length > 0)
    .slice(0, 10)
    .join(', ');
  return fields.length === 0
    ? 'failed contract validation'
    : `failed contract validation (${fields})`;
}

function describeValidationFailure(record: SocialCaptureRecord): string {
  const parsed = SocialCaptureRecordSchema.safeParse(record);
  return parsed.success ? 'record is valid' : `record ${describeIssues(parsed.error.issues)}`;
}

function describeCommentValidationFailure(comment: SocialCaptureComment): string {
  const parsed = SocialCaptureCommentSchema.safeParse(comment);
  return parsed.success ? 'comment is valid' : `comment ${describeIssues(parsed.error.issues)}`;
}

/**
 * Post and comment signals share one deterministic id space. A merge keeps the
 * first signal per id, so a duplicated identity is emitted once; post signals
 * come first and keep precedence over a comment signal with the same id.
 */
function dedupeSignals(signals: readonly SocialSignal[]): SocialSignal[] {
  const byId = new Map<string, SocialSignal>();
  for (const signal of signals) {
    if (!byId.has(signal.id)) {
      byId.set(signal.id, signal);
    }
  }
  return [...byId.values()];
}

function emptyBatchOutcome(): BatchWriteOutcome {
  return {
    postCount: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedCount: 0,
    commentCount: 0,
    commentsImportedCount: 0,
    commentsUpdatedCount: 0,
    commentsSkippedCount: 0,
    postIds: [],
    commentIds: [],
    evidenceByPostId: {},
    linksInserted: 0,
    linksUpdated: 0,
    warnings: [],
    errors: [],
  };
}

export class SocialIngestService {
  private readonly database: DatabaseHandle;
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
    this.database = options.database;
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
   * Appends one extension capture batch.
   *
   * The caller owns the run: this method creates no run and finalizes none. It
   * validates each record and comment, resolves product links, then writes
   * posts, metric snapshots, comments, evidence and listing links in a single
   * transaction. Every key is deterministic on the observation, so a replayed
   * batch inserts nothing new.
   *
   * Posts are upserted once per `(platform, externalId)`, while metrics and
   * evidence cover every observation in the batch. A comments-only batch is
   * valid as long as each comment's post is already stored.
   *
   * The product-link resolver may be async, so every record is resolved before
   * the transaction opens: better-sqlite3 transactions are synchronous and
   * must never be held open across an await.
   */
  async ingestBatch(input: SocialIngestBatchInput): Promise<SocialIngestBatchResult> {
    const warnings: string[] = [...(input.warnings ?? [])];
    const errors: SocialIngestError[] = [];
    const records = this.validateBatchRecords(input, warnings, errors);
    const validatedComments = this.validateBatchComments(input, warnings, errors);
    const plannedLinks = await this.resolveBatchProductLinks(records);
    const existingLinkKeys = this.existingProductLinkKeys(plannedLinks);

    const outcome =
      records.length === 0 && validatedComments.comments.length === 0
        ? emptyBatchOutcome()
        : this.database.db.transaction((tx) =>
            this.writeBatch(
              input,
              records,
              validatedComments.comments,
              plannedLinks,
              existingLinkKeys,
              tx,
            ),
          );

    return {
      batchId: input.batchId,
      postCount: outcome.postCount,
      importedCount: outcome.importedCount,
      updatedCount: outcome.updatedCount,
      skippedCount: outcome.skippedCount,
      commentCount: outcome.commentCount,
      commentsImportedCount: outcome.commentsImportedCount,
      commentsUpdatedCount: outcome.commentsUpdatedCount,
      commentsSkippedCount: validatedComments.skippedCount + outcome.commentsSkippedCount,
      errorCount: errors.length + outcome.errors.length,
      postIds: outcome.postIds,
      commentIds: outcome.commentIds,
      evidenceByPostId: outcome.evidenceByPostId,
      linksInserted: outcome.linksInserted,
      linksUpdated: outcome.linksUpdated,
      warnings: [...warnings, ...outcome.warnings].slice(0, MAX_RUN_WARNINGS),
      errors: [...errors, ...outcome.errors].slice(0, MAX_RUN_ERRORS),
    };
  }

  /**
   * Resolves every unique post's product links before the transaction opens.
   *
   * `writeBatch` runs inside better-sqlite3's synchronous callback, so an async
   * resolver must never be awaited there. Resolving once per `(platform,
   * externalId)` also keeps several observations of one post from repeating
   * the lookup; the writer keys the candidates the same way.
   */
  private async resolveBatchProductLinks(
    records: readonly SocialCaptureRecord[],
  ): Promise<Map<string, readonly SocialProductLinkCandidate[]>> {
    const planned = new Map<string, readonly SocialProductLinkCandidate[]>();
    for (const record of uniqueBatchRecords(records)) {
      const candidates = await this.productLinkResolver({
        record,
        postId: postIdFor(record.platform, record.externalId),
      });
      if (candidates.length > 0) {
        planned.set(recordKey(record.platform, record.externalId), candidates);
      }
    }
    return planned;
  }

  /**
   * Existing `(postId, listingId)` keys for the listings this batch resolves
   * to. Read before the upsert so the writer can count inserted versus updated
   * links without querying inside the synchronous transaction.
   */
  private existingProductLinkKeys(
    plannedLinks: ReadonlyMap<string, readonly SocialProductLinkCandidate[]>,
  ): Set<string> {
    const listingIds = new Set<string>();
    for (const candidates of plannedLinks.values()) {
      for (const candidate of candidates) {
        listingIds.add(candidate.listingId);
      }
    }
    if (listingIds.size === 0) {
      return new Set();
    }
    return new Set(
      this.postListings
        .listByListingIds([...listingIds])
        .map((link) => postListingKey(link.postId, link.listingId)),
    );
  }

  private validateBatchRecords(
    input: SocialIngestBatchInput,
    warnings: string[],
    errors: SocialIngestError[],
  ): SocialCaptureRecord[] {
    const records: SocialCaptureRecord[] = [];
    for (const [index, record] of input.records.entries()) {
      const parsed = SocialCaptureRecordSchema.safeParse(record);
      if (!parsed.success) {
        const candidate = record as Partial<SocialCaptureRecord>;
        const message = describeValidationFailure(record);
        errors.push({
          code: 'INVALID_RECORD',
          message,
          ...(typeof candidate.platform === 'string' ? { platform: candidate.platform } : {}),
          ...(typeof candidate.externalId === 'string' ? { externalId: candidate.externalId } : {}),
        });
        const label =
          typeof candidate.externalId === 'string' ? candidate.externalId : `record #${index + 1}`;
        warnings.push(`${label} skipped: ${message}`);
        continue;
      }

      if (parsed.data.platform !== input.platform) {
        const message = `platform ${parsed.data.platform} does not match batch platform ${input.platform}`;
        errors.push({
          code: 'PLATFORM_MISMATCH',
          message,
          platform: parsed.data.platform,
          externalId: parsed.data.externalId,
        });
        warnings.push(`${parsed.data.externalId} skipped: ${message}`);
        continue;
      }

      records.push(parsed.data);
    }
    return records;
  }

  private validateBatchComments(
    input: SocialIngestBatchInput,
    warnings: string[],
    errors: SocialIngestError[],
  ): { comments: SocialCaptureComment[]; skippedCount: number } {
    const comments: SocialCaptureComment[] = [];
    let skippedCount = 0;
    for (const [index, comment] of (input.comments ?? []).entries()) {
      const parsed = SocialCaptureCommentSchema.safeParse(comment);
      if (!parsed.success) {
        skippedCount += 1;
        const candidate = comment as Partial<SocialCaptureComment>;
        const message = describeCommentValidationFailure(comment);
        errors.push({
          code: 'INVALID_COMMENT',
          message,
          ...(typeof candidate.platform === 'string' ? { platform: candidate.platform } : {}),
          ...(typeof candidate.externalId === 'string' ? { externalId: candidate.externalId } : {}),
        });
        const label =
          typeof candidate.externalId === 'string'
            ? `comment ${candidate.externalId}`
            : `comment #${index + 1}`;
        warnings.push(`${label} skipped: ${message}`);
        continue;
      }

      if (parsed.data.platform !== input.platform) {
        skippedCount += 1;
        const message = `comment platform ${parsed.data.platform} does not match batch platform ${input.platform}`;
        errors.push({
          code: 'PLATFORM_MISMATCH',
          message,
          platform: parsed.data.platform,
          externalId: parsed.data.externalId,
        });
        warnings.push(`comment ${parsed.data.externalId} skipped: ${message}`);
        continue;
      }

      comments.push(parsed.data);
    }
    return { comments, skippedCount };
  }

  /**
   * Computes platform-scoped signals for a subject and persists the ones that
   * carry evidence. Signals that reference no evidence are skipped with a
   * warning: a conclusion without traceable evidence must not reach the store.
   *
   * Posts and comments are independent inputs: a comment-only capture still
   * yields a pain point, and a post-only capture still yields demand, creator
   * attention and momentum. Signals are deduplicated by id after merging.
   */
  computeAndStoreSignals(input: ComputeAndStoreSignalsInput): SocialSignalRecord[] {
    const now = input.now ?? this.timestamp();
    const postSignals =
      input.posts.length === 0
        ? []
        : computeSocialSignals({
            subjectType: input.subject.type,
            subjectId: input.subject.id,
            posts: input.posts,
            ...(input.snapshots === undefined ? {} : { snapshots: input.snapshots }),
            ...(input.evidenceByPostId === undefined
              ? {}
              : { evidenceByPostId: input.evidenceByPostId }),
            window: input.window,
            now,
            ...(input.minSampleSize === undefined ? {} : { minSampleSize: input.minSampleSize }),
          });
    const commentSignals = this.computeCommentSignalsFor(input, now);
    const signals = dedupeSignals([...postSignals, ...commentSignals]);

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

  /**
   * Comment pain point for the same subject, platform and window as the post
   * signals. Comment signals are platform-scoped, so a run without a post and
   * without an explicit platform cannot be scored; the skip is reported as a
   * warning instead of guessing a platform.
   */
  private computeCommentSignalsFor(
    input: ComputeAndStoreSignalsInput,
    now: string,
  ): SocialSignal[] {
    const comments = input.comments ?? [];
    if (comments.length === 0) {
      return [];
    }

    const platform = input.platform ?? input.posts[0]?.platform;
    if (platform === undefined) {
      input.onWarning?.('comment signals skipped: the capture platform is unknown');
      return [];
    }

    return computeCommentSignals({
      subjectType: input.subject.type,
      subjectId: input.subject.id,
      platform,
      comments: comments.map((comment) => ({
        id: comment.id,
        text: comment.text,
        ...(comment.evidenceId === undefined ? {} : { evidenceId: comment.evidenceId }),
      })),
      window: input.window,
      now,
      ...(input.minSampleSize === undefined ? {} : { minSampleSize: input.minSampleSize }),
    });
  }

  /**
   * Writes one batch. Runs inside the caller's Drizzle transaction so posts,
   * metric snapshots, comments, evidence and listing links either all land or
   * none do.
   *
   * Only the post rows are deduplicated by `(platform, externalId)`; metrics
   * and evidence iterate every observation so two captures of the same post at
   * different times both contribute rows. Foreign keys always use the stored
   * post id returned by `upsertMany`, never the locally computed id.
   *
   * Product-link candidates were resolved by the caller before this
   * transaction opened and are keyed by `(platform, externalId)`. They are
   * written here against the stored post id.
   */
  private writeBatch(
    input: SocialIngestBatchInput,
    records: readonly SocialCaptureRecord[],
    comments: readonly SocialCaptureComment[],
    plannedLinks: ReadonlyMap<string, readonly SocialProductLinkCandidate[]>,
    existingLinkKeys: ReadonlySet<string>,
    tx: DatabaseTransaction,
  ): BatchWriteOutcome {
    const postRecords = uniqueBatchRecords(records);

    const postExternalIds = new Set(postRecords.map((record) => record.externalId));
    for (const comment of comments) {
      postExternalIds.add(comment.postExternalId);
    }

    const existingByKey = new Map<string, SocialPostRecord>();
    for (const existing of this.posts.findByPlatformExternalIds(
      input.platform,
      [...postExternalIds],
      tx,
    )) {
      existingByKey.set(recordKey(existing.platform, existing.externalId), existing);
    }

    const plans = postRecords.map((record) =>
      this.planBatchPost(
        input,
        record,
        existingByKey.get(recordKey(record.platform, record.externalId)),
      ),
    );

    const storedPosts = this.posts.upsertMany(
      plans.map((plan) => plan.postInput),
      tx,
    );
    const storedByKey = new Map(
      storedPosts.map((post) => [recordKey(post.platform, post.externalId), post]),
    );

    // Comments may target a post that is not part of this batch; resolve those
    // from the stored rows as well.
    const postIdByExternalId = new Map<string, string>();
    for (const post of storedPosts) {
      postIdByExternalId.set(post.externalId, post.id);
    }
    for (const post of existingByKey.values()) {
      if (!postIdByExternalId.has(post.externalId)) {
        postIdByExternalId.set(post.externalId, post.id);
      }
    }

    const metricInputs: InsertSocialMetricInput[] = [];
    const evidenceInputs: EvidenceInput[] = [];
    const evidenceIdsByKey = new Map<string, string[]>();
    for (const record of records) {
      const stored = requireStoredPost(storedByKey, record);
      const observedAt = record.provenance.capturedAt;

      if (hasMetrics(record)) {
        metricInputs.push({
          id: metricIdFor(stored.id, observedAt),
          postId: stored.id,
          observedAt,
          collectedAt: observedAt,
          ...record.metrics,
          sourceRunId: input.runId,
          evidenceId: evidenceIdFor(
            'post',
            record.platform,
            record.externalId,
            'metrics',
            observedAt,
          ),
        });
      }

      const recordEvidence = buildEvidence(record);
      evidenceInputs.push(...recordEvidence);
      const key = recordKey(record.platform, record.externalId);
      const evidenceIds = evidenceIdsByKey.get(key) ?? [];
      evidenceIds.push(...recordEvidence.map((entry) => entry.id));
      evidenceIdsByKey.set(key, evidenceIds);
    }

    const insertedMetrics = this.metrics.insertMany(metricInputs, tx);
    const postsWithNewMetric = new Set(insertedMetrics.map((metric) => metric.postId));

    const commentOutcome = this.writeBatchComments(input, comments, postIdByExternalId, tx);
    evidenceInputs.push(...commentOutcome.evidenceInputs);

    const insertedEvidence = this.evidence.insertMany(evidenceInputs, tx);
    const insertedEvidenceIds = new Set(insertedEvidence.map((entry) => entry.id));
    const postsWithNewEvidence = new Set(
      storedPosts
        .filter((post) =>
          (evidenceIdsByKey.get(recordKey(post.platform, post.externalId)) ?? []).some((id) =>
            insertedEvidenceIds.has(id),
          ),
        )
        .map((post) => post.id),
    );

    const linkInputsByKey = new Map<string, UpsertSocialPostListingInput>();
    for (const plan of plans) {
      const stored = requireStoredPost(storedByKey, plan.record);
      const candidates =
        plannedLinks.get(recordKey(plan.record.platform, plan.record.externalId)) ?? [];
      for (const candidate of candidates) {
        const link: UpsertSocialPostListingInput = {
          postId: stored.id,
          listingId: candidate.listingId,
          mentionType: candidate.mentionType ?? 'product_link',
          method: candidate.method ?? 'url',
          confidence: clampConfidence(candidate.confidence),
          evidenceId: plan.evidenceId,
        };
        // Mirror the repository's `(postId, listingId)` dedupe so the counts
        // describe rows, not repeated candidates.
        linkInputsByKey.set(postListingKey(link.postId, link.listingId), link);
      }
    }
    const linkInputs = [...linkInputsByKey.values()];
    if (linkInputs.length > 0) {
      this.postListings.upsertMany(linkInputs, tx);
    }
    const linksInserted = linkInputs.filter(
      (link) => !existingLinkKeys.has(postListingKey(link.postId, link.listingId)),
    ).length;
    const linksUpdated = linkInputs.length - linksInserted;

    const postIds: string[] = [];
    const evidenceByPostId: Record<string, string> = {};
    let importedCount = 0;
    let updatedCount = 0;
    let skippedCount = 0;

    for (const plan of plans) {
      const stored = requireStoredPost(storedByKey, plan.record);
      postIds.push(stored.id);
      evidenceByPostId[stored.id] = plan.evidenceId;

      if (plan.existing === undefined) {
        importedCount += 1;
        continue;
      }

      const contentChanged =
        plan.existing.contentHash !== plan.contentHash ||
        plan.existing.url !== plan.record.url ||
        plan.existing.kind !== plan.record.kind ||
        plan.existing.publishedAt !== plan.record.publishedAt;
      if (
        contentChanged ||
        postsWithNewMetric.has(stored.id) ||
        postsWithNewEvidence.has(stored.id)
      ) {
        updatedCount += 1;
      } else {
        skippedCount += 1;
      }
    }

    return {
      postCount: plans.length,
      importedCount,
      updatedCount,
      skippedCount,
      commentCount: commentOutcome.commentCount,
      commentsImportedCount: commentOutcome.commentsImportedCount,
      commentsUpdatedCount: commentOutcome.commentsUpdatedCount,
      commentsSkippedCount: commentOutcome.commentsSkippedCount,
      postIds,
      commentIds: commentOutcome.commentIds,
      evidenceByPostId,
      linksInserted,
      linksUpdated,
      warnings: commentOutcome.warnings,
      errors: commentOutcome.errors,
    };
  }

  private planBatchPost(
    input: SocialIngestBatchInput,
    record: SocialCaptureRecord,
    existing: SocialPostRecord | undefined,
  ): BatchPostPlan {
    const capturedAt = record.provenance.capturedAt;
    const contentHash = contentHashFor(record);
    const evidenceId = evidenceIdFor('post', record.platform, record.externalId, 'url', capturedAt);

    return {
      record,
      existing,
      contentHash,
      evidenceId,
      postInput: {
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
        lastIngestRunId: input.runId,
        publishedAt: record.publishedAt,
        firstSeenAt: capturedAt,
        lastSeenAt: capturedAt,
        contentHash,
        authState: record.provenance.authState,
        attributes: postAttributes(record),
        qualityFlags: [],
        evidenceId,
      },
    };
  }

  /**
   * Resolves and upserts the batch's comments.
   *
   * A comment needs its post to exist in this batch or the database. Parents
   * are resolved by external id within the same post; an unknown parent keeps
   * the comment top-level with a warning. Ids are deterministic, and existing
   * rows keep their surrogate id via the repository's conflict update.
   */
  private writeBatchComments(
    input: SocialIngestBatchInput,
    comments: readonly SocialCaptureComment[],
    postIdByExternalId: ReadonlyMap<string, string>,
    tx: DatabaseTransaction,
  ): BatchCommentOutcome {
    const warnings: string[] = [];
    const errors: SocialIngestError[] = [];
    const planned: PlannedBatchComment[] = [];
    let skippedCount = 0;

    for (const comment of uniqueBatchComments(comments)) {
      const postId = postIdByExternalId.get(comment.postExternalId);
      if (postId === undefined) {
        skippedCount += 1;
        const message = `post ${comment.postExternalId} is not in the batch or database`;
        warnings.push(`comment ${comment.externalId} skipped: ${message}`);
        errors.push({
          code: 'COMMENT_POST_NOT_FOUND',
          message: `comment ${comment.externalId}: ${message}`,
          platform: comment.platform,
          externalId: comment.externalId,
        });
        continue;
      }
      planned.push({ comment, postId });
    }

    const lookupIds = new Set<string>();
    for (const entry of planned) {
      lookupIds.add(entry.comment.externalId);
      const parentExternalId = entry.comment.parentExternalId;
      if (parentExternalId !== undefined) {
        lookupIds.add(parentExternalId);
      }
    }

    // Existing rows are read before the upsert so replay counts are exact and
    // a comment keeps its original surrogate id across refreshes.
    const existing = this.comments.findByPlatformExternalIds(input.platform, [...lookupIds], tx);
    const existingByExternalId = new Map(existing.map((comment) => [comment.externalId, comment]));

    const plannedByExternalId = new Map(planned.map((entry) => [entry.comment.externalId, entry]));
    const idByExternalId = new Map(
      planned.map((entry) => [
        entry.comment.externalId,
        existingByExternalId.get(entry.comment.externalId)?.id ??
          commentIdFor(entry.comment.platform, entry.comment.externalId),
      ]),
    );

    const inputs: UpsertSocialCommentInput[] = [];
    for (const entry of planned) {
      const { comment, postId } = entry;
      let parentId: string | undefined;
      const parentExternalId = comment.parentExternalId;
      if (parentExternalId !== undefined) {
        const plannedParent = plannedByExternalId.get(parentExternalId);
        const storedParent = existingByExternalId.get(parentExternalId);
        if (plannedParent !== undefined && plannedParent.postId === postId) {
          parentId = idByExternalId.get(parentExternalId);
        } else if (storedParent !== undefined && storedParent.postId === postId) {
          parentId = storedParent.id;
        } else {
          warnings.push(
            `comment ${comment.externalId} kept top-level: parent ${parentExternalId} was not found on post ${comment.postExternalId}`,
          );
        }
      }

      const id = idByExternalId.get(comment.externalId);
      if (id === undefined) {
        throw new AppError(
          'INTERNAL_ERROR',
          `social comment ${comment.platform}/${comment.externalId} has no planned id`,
        );
      }
      inputs.push(this.planBatchComment(input, comment, postId, id, parentId));
    }

    let commentsImportedCount = 0;
    let commentsUpdatedCount = 0;
    for (const entry of planned) {
      if (existingByExternalId.has(entry.comment.externalId)) {
        commentsUpdatedCount += 1;
      } else {
        commentsImportedCount += 1;
      }
    }

    const stored = inputs.length === 0 ? [] : this.comments.upsertMany(inputs, tx);
    const writtenExternalIds = new Set(inputs.map((entry) => entry.externalId));
    const evidenceInputs = comments
      .filter((comment) => writtenExternalIds.has(comment.externalId))
      .flatMap((comment) => buildCommentEvidence(comment));

    return {
      commentCount: inputs.length,
      commentsImportedCount,
      commentsUpdatedCount,
      commentsSkippedCount: skippedCount,
      commentIds: stored.map((comment) => comment.id),
      evidenceInputs,
      warnings,
      errors,
    };
  }

  private planBatchComment(
    input: SocialIngestBatchInput,
    comment: SocialCaptureComment,
    postId: string,
    id: string,
    parentId: string | undefined,
  ): UpsertSocialCommentInput {
    return {
      id,
      postId,
      platform: comment.platform,
      externalId: comment.externalId,
      ...(parentId === undefined ? {} : { parentId }),
      ...(comment.author === undefined
        ? {}
        : {
            authorExternalId: comment.author.externalId,
            authorHandle: comment.author.handle,
            authorDisplayName: comment.author.displayName,
          }),
      text: comment.text,
      language: comment.language,
      ...(comment.metrics?.likeCount === undefined ? {} : { likeCount: comment.metrics.likeCount }),
      // A comment's reply counter is its own comment count on the platform.
      ...(comment.metrics?.commentCount === undefined
        ? {}
        : { replyCount: comment.metrics.commentCount }),
      publishedAt: comment.publishedAt,
      collectedAt: comment.provenance.capturedAt,
      sourceRunId: input.runId,
      evidenceId: evidenceIdFor(
        'comment',
        comment.platform,
        comment.externalId,
        'text',
        comment.provenance.capturedAt,
      ),
    };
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
    const evidenceId = evidenceIdFor('post', record.platform, record.externalId, 'url', capturedAt);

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
        evidenceId: evidenceIdFor(
          'post',
          record.platform,
          record.externalId,
          'metrics',
          capturedAt,
        ),
      });
      metricInserted = inserted !== undefined;
    }

    // 3. Comments are a v1 hook: Zeeschuimer exports carry posts only.
    const commentsInserted = this.upsertComments(record, storedPost.id, runId);

    // 4. Product links. Unresolved URLs remain in `attributes_json.productLinks`.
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
