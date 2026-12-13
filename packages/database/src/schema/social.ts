import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/**
 * Social signals domain (v1). Eight tables only: authors, ingest runs, posts,
 * post metrics, comments, trend points, post↔listing bridges and signals.
 *
 * Conventions follow the rest of this package: text ids, ISO text timestamps,
 * integer booleans, JSON text columns and logical references (no `references`).
 */

/**
 * A social author/profile. Posts and comments keep their flat author columns
 * for query compatibility; this table owns the canonical profile and history.
 */
export const socialAuthors = sqliteTable(
  'social_authors',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    externalId: text('external_id').notNull(),
    handle: text('handle'),
    displayName: text('display_name'),
    avatarUrl: text('avatar_url'),
    bio: text('bio'),
    profileUrl: text('profile_url'),
    followerCount: integer('follower_count'),
    followingCount: integer('following_count'),
    postCount: integer('post_count'),
    isVerified: integer('is_verified', { mode: 'boolean' }),
    joinedAt: text('joined_at'),
    metadataJson: text('metadata_json').notNull().default('{}'),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
  },
  (table) => [
    uniqueIndex('ux_social_authors_platform_external').on(table.platform, table.externalId),
    index('idx_social_authors_handle').on(table.platform, table.handle),
    index('idx_social_authors_last_seen').on(table.lastSeenAt),
  ],
);

export const socialIngestRuns = sqliteTable(
  'social_ingest_runs',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    accessMethod: text('access_method').notNull(),
    provider: text('provider').notNull(),
    mode: text('mode'),
    targetJson: text('target_json'),
    subjectJson: text('subject_json'),
    adapterVersion: text('adapter_version'),
    extensionVersion: text('extension_version'),
    postCount: integer('post_count').notNull().default(0),
    commentCount: integer('comment_count').notNull().default(0),
    postIdsJson: text('post_ids_json').notNull().default('[]'),
    batchIdsJson: text('batch_ids_json').notNull().default('[]'),
    sourceId: text('source_id'),
    query: text('query'),
    platformsJson: text('platforms_json').notNull().default('[]'),
    windowFrom: text('window_from'),
    windowTo: text('window_to'),
    /** Whether the caller declared an explicit observation window (0/1 boolean). */
    windowDeclared: integer('window_declared').notNull().default(0),
    status: text('status').notNull(),
    filePath: text('file_path'),
    fileHash: text('file_hash'),
    recordCount: integer('record_count').notNull().default(0),
    importedCount: integer('imported_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    errorCount: integer('error_count').notNull().default(0),
    costJson: text('cost_json').notNull().default('{}'),
    warningsJson: text('warnings_json').notNull().default('[]'),
    errorsJson: text('errors_json').notNull().default('[]'),
    startedAt: text('started_at'),
    completedAt: text('completed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_social_ingest_runs_status').on(table.status),
    index('idx_social_ingest_runs_created').on(table.createdAt),
    index('idx_social_ingest_runs_provider').on(table.provider),
    index('idx_social_ingest_runs_source').on(table.sourceId),
  ],
);

export const socialPosts = sqliteTable(
  'social_posts',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    externalId: text('external_id').notNull(),
    kind: text('kind').notNull(),
    url: text('url').notNull(),
    title: text('title'),
    text: text('text'),
    language: text('language'),
    authorExternalId: text('author_external_id'),
    authorHandle: text('author_handle'),
    authorDisplayName: text('author_display_name'),
    authorFollowerCount: integer('author_follower_count'),
    lastIngestRunId: text('last_ingest_run_id'),
    publishedAt: text('published_at'),
    firstSeenAt: text('first_seen_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    contentHash: text('content_hash'),
    authState: text('auth_state'),
    attributesJson: text('attributes_json').notNull().default('{}'),
    qualityFlagsJson: text('quality_flags_json').notNull().default('[]'),
    evidenceId: text('evidence_id'),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    uniqueIndex('ux_social_posts_platform_external').on(table.platform, table.externalId),
    index('idx_social_posts_platform_published').on(table.platform, table.publishedAt),
    index('idx_social_posts_author').on(table.authorExternalId),
    index('idx_social_posts_last_seen').on(table.lastSeenAt),
    index('idx_social_posts_last_ingest_run').on(table.lastIngestRunId),
  ],
);

export const socialPostMetrics = sqliteTable(
  'social_post_metrics',
  {
    id: text('id').primaryKey(),
    postId: text('post_id').notNull(),
    observedAt: text('observed_at').notNull(),
    collectedAt: text('collected_at').notNull(),
    viewCount: integer('view_count'),
    likeCount: integer('like_count'),
    commentCount: integer('comment_count'),
    shareCount: integer('share_count'),
    saveCount: integer('save_count'),
    repostCount: integer('repost_count'),
    quoteCount: integer('quote_count'),
    score: integer('score'),
    upvoteRatio: real('upvote_ratio'),
    sourceRunId: text('source_run_id').notNull(),
    evidenceId: text('evidence_id'),
  },
  (table) => [
    uniqueIndex('ux_social_post_metrics_post_observed').on(table.postId, table.observedAt),
    index('idx_social_post_metrics_observed').on(table.observedAt),
  ],
);

export const socialComments = sqliteTable(
  'social_comments',
  {
    id: text('id').primaryKey(),
    postId: text('post_id').notNull(),
    platform: text('platform').notNull(),
    externalId: text('external_id').notNull(),
    parentId: text('parent_id'),
    authorExternalId: text('author_external_id'),
    authorHandle: text('author_handle'),
    authorDisplayName: text('author_display_name'),
    text: text('text'),
    language: text('language'),
    likeCount: integer('like_count'),
    replyCount: integer('reply_count'),
    publishedAt: text('published_at'),
    collectedAt: text('collected_at').notNull(),
    sourceRunId: text('source_run_id'),
    evidenceId: text('evidence_id'),
    deletedAt: text('deleted_at'),
  },
  (table) => [
    uniqueIndex('ux_social_comments_platform_external').on(table.platform, table.externalId),
    index('idx_social_comments_post').on(table.postId, table.publishedAt),
    /** Finalize reads a run's captured comments in published order without a scan. */
    index('idx_social_comments_source_run').on(table.sourceRunId, table.publishedAt),
    index('idx_social_comments_author').on(table.authorExternalId),
  ],
);

export const socialTrendPoints = sqliteTable(
  'social_trend_points',
  {
    id: text('id').primaryKey(),
    platform: text('platform').notNull(),
    provider: text('provider').notNull(),
    term: text('term').notNull(),
    termKind: text('term_kind').notNull(),
    region: text('region').notNull().default('*'),
    granularity: text('granularity').notNull().default('day'),
    observedAt: text('observed_at').notNull(),
    rank: integer('rank'),
    value: real('value'),
    changePct: real('change_pct'),
    sourceRunId: text('source_run_id'),
    evidenceId: text('evidence_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('ux_social_trend_points_identity').on(
      table.platform,
      table.provider,
      table.term,
      table.termKind,
      table.region,
      table.granularity,
      table.observedAt,
    ),
    index('idx_social_trend_points_observed').on(table.observedAt),
  ],
);

export const socialPostListings = sqliteTable(
  'social_post_listings',
  {
    postId: text('post_id').notNull(),
    listingId: text('listing_id').notNull(),
    mentionType: text('mention_type').notNull(),
    method: text('method').notNull(),
    confidence: real('confidence').notNull(),
    evidenceId: text('evidence_id'),
    reviewedAt: text('reviewed_at'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.postId, table.listingId] }),
    index('idx_social_post_listings_listing').on(table.listingId),
  ],
);

export const socialSignals = sqliteTable(
  'social_signals',
  {
    id: text('id').primaryKey(),
    subjectType: text('subject_type').notNull(),
    subjectId: text('subject_id').notNull(),
    platform: text('platform').notNull().default('*'),
    signalType: text('signal_type').notNull(),
    score: real('score'),
    confidence: real('confidence').notNull(),
    sampleSize: integer('sample_size').notNull(),
    windowFrom: text('window_from').notNull(),
    windowTo: text('window_to').notNull(),
    methodology: text('methodology').notNull(),
    version: text('version').notNull(),
    computedAt: text('computed_at').notNull(),
    evidenceIdsJson: text('evidence_ids_json').notNull().default('[]'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('idx_social_signals_subject').on(table.subjectType, table.subjectId, table.signalType),
    index('idx_social_signals_platform_type').on(
      table.platform,
      table.signalType,
      table.computedAt,
    ),
    index('idx_social_signals_confidence').on(table.confidence),
  ],
);
