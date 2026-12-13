import { createHash } from 'node:crypto';

import {
  SocialCaptureCommentSchema,
  SocialCaptureRecordSchema,
  type JsonObject,
  type SocialCaptureAuthor,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialPlatform,
  type SocialPost,
  type SocialSignal,
  type SocialSignalSubjectType,
} from '@product-scout/contracts';
import {
  EvidenceRepository,
  SocialAuthorRepository,
  SocialCommentRepository,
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
  type UpsertSocialAuthorInput,
  type UpsertSocialCommentInput,
  type UpsertSocialPostInput,
  type UpsertSocialPostListingInput,
} from '@product-scout/database';
import {
  computeCommentSignals,
  computeSocialSignals,
  type SocialMetricSnapshot,
} from '@product-scout/intelligence';
import { AppError } from '@product-scout/shared';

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
 * Social ingestion for extension capture batches.
 *
 * Capture records are validated, then normalized, deduplicated, evidenced and
 * optionally scored without going through the listing `runDataPipeline`. The
 * listing pipeline expects prices, sellers and reviews; social posts have none
 * of those, so reusing it would fabricate columns and mix comment/thread data
 * into the marketplace tables.
 *
 * Idempotency is enforced by the storage layer:
 * - posts use `(platform, external_id)`;
 * - metric snapshots use `(post_id, observed_at)`;
 * - evidence ids are derived from the evidence entity (post or comment),
 *   platform, external id, field and observation time, so a post and a comment
 *   with the same ids cannot collide and a replay inserts nothing new;
 * - product links use `(post_id, listing_id)`.
 */

/** Methodology attached to every evidence row created from a capture batch. */
export const SOCIAL_EVIDENCE_METHODOLOGY = 'extension-capture-v1';

const SOCIAL_EVIDENCE_SOURCE_TYPE = 'user_provided';
const MAX_RUN_WARNINGS = 50;
const MAX_RUN_ERRORS = 100;
const MAX_EVIDENCE_VALUE_CHARS = 2_000;

export interface SocialSignalSubject {
  type: SocialSignalSubjectType;
  id: string;
}

export interface SocialIngestWindow {
  from: string;
  to: string;
}

export interface SocialIngestError {
  code: string;
  message: string;
  line?: number;
  platform?: string;
  externalId?: string;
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
  authors: SocialAuthorRepository;
  posts: SocialPostRepository;
  comments: SocialCommentRepository;
  metrics: SocialMetricRepository;
  postListings: SocialPostListingRepository;
  signals: SocialSignalRepository;
  evidence: EvidenceRepository;
}

export interface SocialIngestServiceOptions {
  database: DatabaseHandle;
  /** Reuse container-owned repositories instead of constructing new ones. */
  repositories?: Partial<SocialIngestRepositories>;
  /** Optional product-link stage; defaults to a no-op. */
  productLinkResolver?: SocialProductLinkResolver;
  now?: () => Date;
}

interface MergedBatchAuthor {
  platform: SocialPlatform;
  author: SocialCaptureAuthor;
  firstSeenAt: string;
  lastSeenAt: string;
}

interface BatchPostPlan {
  record: SocialCaptureRecord;
  existing: SocialPostRecord | undefined;
  contentHash: string | undefined;
  /** URL evidence id for this observation; also stored on the post row. */
  evidenceId: string;
  postInput: UpsertSocialPostInput;
}

interface MergedBatchRecord {
  record: SocialCaptureRecord;
  /** Earliest observation of the post in the batch. */
  firstSeenAt: string;
  /** Latest observation of the post in the batch. */
  lastSeenAt: string;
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
  // Namespaced so all evidence for a comment is distinguishable from post
  // evidence even when both share a platform and external id.
  const sourceId = `comment:${comment.platform}:${comment.externalId}`;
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

function hasMetrics(record: SocialCaptureRecord): boolean {
  return record.metrics !== undefined && Object.keys(record.metrics).length > 0;
}

function recordKey(platform: string, externalId: string): string {
  return `${platform}\u0000${externalId}`;
}

function postListingKey(postId: string, listingId: string): string {
  return `${postId}\u0000${listingId}`;
}

function timestampOf(value: string): number {
  return Date.parse(value);
}

function earliestTimestamp(left: string, right: string): string {
  return timestampOf(right) < timestampOf(left) ? right : left;
}

function latestTimestamp(left: string, right: string): string {
  return timestampOf(right) > timestampOf(left) ? right : left;
}

function unionProductLinks(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): string[] | undefined {
  const merged = new Set<string>(left ?? []);
  for (const url of right ?? []) {
    merged.add(url);
  }
  return merged.size === 0 ? undefined : [...merged];
}

/**
 * Merges the batch's repeated observations of one post into the single row the
 * repository keeps. The last copy's defined content wins, product URLs from
 * every copy are unioned, and the seen window spans all observations.
 *
 * Metrics and evidence still iterate every raw observation, so nothing is lost
 * when two copies of one post carry different links or capture times.
 */
function mergeBatchRecord(
  merged: MergedBatchRecord,
  record: SocialCaptureRecord,
): MergedBatchRecord {
  const previous = merged.record;
  const productLinks = unionProductLinks(previous.productLinks, record.productLinks);
  const attributes = { ...previous.attributes, ...record.attributes };
  const seenOrder =
    timestampOf(record.provenance.capturedAt) >= timestampOf(previous.provenance.capturedAt)
      ? record.provenance
      : previous.provenance;

  return {
    record: {
      ...previous,
      captureId: record.captureId,
      kind: record.kind,
      url: record.url,
      language: record.language ?? previous.language,
      title: record.title ?? previous.title,
      text: record.text ?? previous.text,
      author: record.author ?? previous.author,
      publishedAt: record.publishedAt ?? previous.publishedAt,
      metrics: record.metrics ?? previous.metrics,
      hashtags: record.hashtags ?? previous.hashtags,
      mentions: record.mentions ?? previous.mentions,
      media: record.media ?? previous.media,
      raw: record.raw ?? previous.raw,
      provenance: seenOrder,
      ...(productLinks === undefined ? { productLinks: undefined } : { productLinks }),
      ...(Object.keys(attributes).length === 0 ? { attributes: undefined } : { attributes }),
    },
    firstSeenAt: earliestTimestamp(merged.firstSeenAt, record.provenance.capturedAt),
    lastSeenAt: latestTimestamp(merged.lastSeenAt, record.provenance.capturedAt),
  };
}

/**
 * Deduplicates post rows by `(platform, externalId)` while keeping every
 * copy's product links and observation window. The merged record appears at the
 * position where the key first occurs, mirroring the repository's batch upsert.
 */
function uniqueBatchRecords(records: readonly SocialCaptureRecord[]): MergedBatchRecord[] {
  const byKey = new Map<string, MergedBatchRecord>();
  for (const record of records) {
    const key = recordKey(record.platform, record.externalId);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, {
        record,
        firstSeenAt: record.provenance.capturedAt,
        lastSeenAt: record.provenance.capturedAt,
      });
      continue;
    }
    byKey.set(key, mergeBatchRecord(existing, record));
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

/**
 * Merges two observations of one author profile. A later capture wins only for
 * fields it actually carries; fields it omits keep the value from the earlier
 * observation so a partial capture cannot erase a richer sibling.
 */
function mergeAuthorProfile(
  previous: SocialCaptureAuthor,
  next: SocialCaptureAuthor,
): SocialCaptureAuthor {
  const handle = next.handle ?? previous.handle;
  const displayName = next.displayName ?? previous.displayName;
  const avatarUrl = next.avatarUrl ?? previous.avatarUrl;
  const bio = next.bio ?? previous.bio;
  const profileUrl = next.profileUrl ?? previous.profileUrl;
  const followerCount = next.followerCount ?? previous.followerCount;
  const followingCount = next.followingCount ?? previous.followingCount;
  const postCount = next.postCount ?? previous.postCount;
  const isVerified = next.isVerified ?? previous.isVerified;
  const joinedAt = next.joinedAt ?? previous.joinedAt;

  return {
    externalId: next.externalId,
    ...(handle === undefined ? {} : { handle }),
    ...(displayName === undefined ? {} : { displayName }),
    ...(avatarUrl === undefined ? {} : { avatarUrl }),
    ...(bio === undefined ? {} : { bio }),
    ...(profileUrl === undefined ? {} : { profileUrl }),
    ...(followerCount === undefined ? {} : { followerCount }),
    ...(followingCount === undefined ? {} : { followingCount }),
    ...(postCount === undefined ? {} : { postCount }),
    ...(isVerified === undefined ? {} : { isVerified }),
    ...(joinedAt === undefined ? {} : { joinedAt }),
  };
}

/**
 * Collects every post and comment author in the batch into one profile per
 * platform and external id. Timestamps span all observations, so the stored
 * profile's lastSeenAt advances while firstSeenAt stays at the first capture.
 */
function collectBatchAuthors(
  records: readonly SocialCaptureRecord[],
  comments: readonly SocialCaptureComment[],
): MergedBatchAuthor[] {
  const byKey = new Map<string, MergedBatchAuthor>();

  const remember = (
    platform: SocialPlatform,
    author: SocialCaptureAuthor | undefined,
    capturedAt: string,
  ): void => {
    if (author === undefined) {
      return;
    }

    const key = recordKey(platform, author.externalId);
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, {
        platform,
        author,
        firstSeenAt: capturedAt,
        lastSeenAt: capturedAt,
      });
      return;
    }

    byKey.set(key, {
      platform,
      author: mergeAuthorProfile(existing.author, author),
      firstSeenAt: earliestTimestamp(existing.firstSeenAt, capturedAt),
      lastSeenAt: latestTimestamp(existing.lastSeenAt, capturedAt),
    });
  };

  for (const record of records) {
    remember(record.platform, record.author, record.provenance.capturedAt);
  }
  for (const comment of comments) {
    remember(comment.platform, comment.author, comment.provenance.capturedAt);
  }

  return [...byKey.values()];
}

function authorUpsertInput(merged: MergedBatchAuthor): UpsertSocialAuthorInput {
  const { author } = merged;
  return {
    platform: merged.platform,
    externalId: author.externalId,
    ...(author.handle === undefined ? {} : { handle: author.handle }),
    ...(author.displayName === undefined ? {} : { displayName: author.displayName }),
    ...(author.avatarUrl === undefined ? {} : { avatarUrl: author.avatarUrl }),
    ...(author.bio === undefined ? {} : { bio: author.bio }),
    ...(author.profileUrl === undefined ? {} : { profileUrl: author.profileUrl }),
    ...(author.followerCount === undefined ? {} : { followerCount: author.followerCount }),
    ...(author.followingCount === undefined ? {} : { followingCount: author.followingCount }),
    ...(author.postCount === undefined ? {} : { postCount: author.postCount }),
    ...(author.isVerified === undefined ? {} : { isVerified: author.isVerified }),
    ...(author.joinedAt === undefined ? {} : { joinedAt: author.joinedAt }),
    firstSeenAt: merged.firstSeenAt,
    lastSeenAt: merged.lastSeenAt,
  };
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

/**
 * Clamps a resolver's confidence to the stored range. A candidate without a
 * usable confidence is skipped rather than assigned a fabricated one.
 */
function clampConfidence(value: number): number | undefined {
  if (!Number.isFinite(value)) {
    return undefined;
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
  private readonly authors: SocialAuthorRepository;
  private readonly posts: SocialPostRepository;
  private readonly comments: SocialCommentRepository;
  private readonly metrics: SocialMetricRepository;
  private readonly postListings: SocialPostListingRepository;
  private readonly signals: SocialSignalRepository;
  private readonly evidence: EvidenceRepository;
  private readonly productLinkResolver: SocialProductLinkResolver;
  private readonly now: () => Date;

  constructor(options: SocialIngestServiceOptions) {
    this.database = options.database;
    this.authors = options.repositories?.authors ?? new SocialAuthorRepository(options.database.db);
    this.posts = options.repositories?.posts ?? new SocialPostRepository(options.database.db);
    this.comments =
      options.repositories?.comments ?? new SocialCommentRepository(options.database.db);
    this.metrics = options.repositories?.metrics ?? new SocialMetricRepository(options.database.db);
    this.postListings =
      options.repositories?.postListings ?? new SocialPostListingRepository(options.database.db);
    this.signals = options.repositories?.signals ?? new SocialSignalRepository(options.database.db);
    this.evidence = options.repositories?.evidence ?? new EvidenceRepository(options.database.db);
    this.productLinkResolver = options.productLinkResolver ?? NO_PRODUCT_LINKS;
    this.now = options.now ?? (() => new Date());
  }

  private timestamp(): string {
    return this.now().toISOString();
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

    const outcome =
      records.length === 0 && validatedComments.comments.length === 0
        ? emptyBatchOutcome()
        : this.database.db.transaction((tx) =>
            this.writeBatch(input, records, validatedComments.comments, plannedLinks, tx),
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
    for (const { record } of uniqueBatchRecords(records)) {
      const candidates = await this.productLinkResolver({
        record,
        postId: postIdFor(record.platform, record.externalId),
      });
      // A resolver may return one listing twice (for example once per URL); the
      // link writer keys rows by listing, so dedupe before storing candidates.
      const byListingId = new Map<string, SocialProductLinkCandidate>();
      for (const candidate of candidates) {
        if (!byListingId.has(candidate.listingId)) {
          byListingId.set(candidate.listingId, candidate);
        }
      }
      const uniqueCandidates = [...byListingId.values()];
      if (uniqueCandidates.length > 0) {
        planned.set(recordKey(record.platform, record.externalId), uniqueCandidates);
      }
    }
    return planned;
  }

  /**
   * Existing `(postId, listingId)` keys for the listings this batch resolves
   * to. The writer calls this inside the batch transaction, immediately before
   * the link upsert, so the inserted/updated counts describe the rows that
   * actually exist at write time rather than at resolver time.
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
    tx: DatabaseTransaction,
  ): BatchWriteOutcome {
    const postRecords = uniqueBatchRecords(records);

    const postExternalIds = new Set(postRecords.map(({ record }) => record.externalId));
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

    const plans = postRecords.map((merged) =>
      this.planBatchPost(
        input,
        merged,
        existingByKey.get(recordKey(merged.record.platform, merged.record.externalId)),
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

    // Author profiles are collected from every written post and from the
    // comments whose post resolves, so a rich author seen on any record
    // enriches the one row and skipped orphan comments add no phantom profile.
    const writtenComments = comments.filter((comment) =>
      postIdByExternalId.has(comment.postExternalId),
    );
    const batchAuthors = collectBatchAuthors(records, writtenComments);
    if (batchAuthors.length > 0) {
      this.authors.upsertMany(batchAuthors.map(authorUpsertInput), tx);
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
        const confidence = clampConfidence(candidate.confidence);
        if (confidence === undefined) {
          commentOutcome.warnings.push(
            `product link ${candidate.listingId} skipped: resolver returned a non-finite confidence`,
          );
          continue;
        }
        const link: UpsertSocialPostListingInput = {
          postId: stored.id,
          listingId: candidate.listingId,
          mentionType: candidate.mentionType,
          method: candidate.method,
          confidence,
          evidenceId: plan.evidenceId,
        };
        // Mirror the repository's `(postId, listingId)` dedupe so the counts
        // describe rows, not repeated candidates.
        linkInputsByKey.set(postListingKey(link.postId, link.listingId), link);
      }
    }
    const linkInputs = [...linkInputsByKey.values()];
    // Read inside the transaction: another writer may have inserted a link
    // between resolution and this batch's write, and the counts must reflect
    // the rows present when the upsert runs.
    const existingLinkKeys = this.existingProductLinkKeys(plannedLinks);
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
    merged: MergedBatchRecord,
    existing: SocialPostRecord | undefined,
  ): BatchPostPlan {
    const { record, firstSeenAt, lastSeenAt } = merged;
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
        firstSeenAt,
        lastSeenAt,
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

    const stored = inputs.length === 0 ? [] : this.comments.upsertMany(inputs, tx);

    // Evidence is inserted here because the inserted rows are what distinguish
    // a real update from an unchanged replay: a deterministic id already in the
    // store returns nothing, a new observation time returns a row.
    const writtenExternalIds = new Set(inputs.map((entry) => entry.externalId));
    const evidenceInputs: EvidenceInput[] = [];
    const evidenceIdsByExternalId = new Map<string, string[]>();
    for (const comment of comments) {
      if (!writtenExternalIds.has(comment.externalId)) {
        continue;
      }
      const entries = buildCommentEvidence(comment);
      evidenceInputs.push(...entries);
      evidenceIdsByExternalId.set(comment.externalId, [
        ...(evidenceIdsByExternalId.get(comment.externalId) ?? []),
        ...entries.map((entry) => entry.id),
      ]);
    }
    const insertedEvidence =
      evidenceInputs.length === 0 ? [] : this.evidence.insertMany(evidenceInputs, tx);
    const insertedEvidenceIds = new Set(insertedEvidence.map((entry) => entry.id));

    let commentsImportedCount = 0;
    let commentsUpdatedCount = 0;
    let commentsSkippedOnReplayCount = 0;
    for (const entry of planned) {
      const { comment } = entry;
      const existingComment = existingByExternalId.get(comment.externalId);
      if (existingComment === undefined) {
        commentsImportedCount += 1;
        continue;
      }

      // The repository coalesces nullable fields on replay: an omitted field
      // keeps its stored value, so compare against the value the row will keep.
      const nextLikeCount = comment.metrics?.likeCount;
      // A comment's reply counter is its own comment count on the platform.
      const nextReplyCount = comment.metrics?.commentCount;
      const nextPublishedAt = comment.publishedAt;
      const contentChanged =
        existingComment.text !== comment.text ||
        (nextLikeCount ?? existingComment.likeCount) !== existingComment.likeCount ||
        (nextReplyCount ?? existingComment.replyCount) !== existingComment.replyCount ||
        (nextPublishedAt ?? existingComment.publishedAt) !== existingComment.publishedAt;
      const hasNewEvidence = (evidenceIdsByExternalId.get(comment.externalId) ?? []).some((id) =>
        insertedEvidenceIds.has(id),
      );

      if (contentChanged || hasNewEvidence) {
        commentsUpdatedCount += 1;
      } else {
        commentsSkippedOnReplayCount += 1;
      }
    }

    return {
      commentCount: inputs.length,
      commentsImportedCount,
      commentsUpdatedCount,
      commentsSkippedCount: skippedCount + commentsSkippedOnReplayCount,
      commentIds: stored.map((comment) => comment.id),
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
}
