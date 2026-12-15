import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/**
 * Per-review aspect extraction state. One row per review holds the cache key
 * (content hash + extractor version) and whether a background LLM pass is
 * still needed.
 */
export const reviewAspectExtractions = sqliteTable(
  'review_aspect_extractions',
  {
    reviewId: text('review_id').primaryKey(),
    listingId: text('listing_id').notNull(),
    contentHash: text('content_hash').notNull(),
    extractorVersion: text('extractor_version').notNull(),
    method: text('method').notNull(),
    modelId: text('model_id'),
    status: text('status').notNull(),
    confidence: real('confidence'),
    needsLlm: integer('needs_llm').notNull().default(0),
    llmEnhanced: integer('llm_enhanced').notNull().default(0),
    llmAttempts: integer('llm_attempts').notNull().default(0),
    llmError: text('llm_error'),
    analyzedAt: text('analyzed_at').notNull(),
  },
  (table) => [
    index('idx_review_aspect_extractions_listing').on(table.listingId),
    index('idx_review_aspect_extractions_needs_llm').on(table.needsLlm),
  ],
);

export const reviewAspectMentions = sqliteTable(
  'review_aspect_mentions',
  {
    id: text('id').primaryKey(),
    reviewId: text('review_id').notNull(),
    listingId: text('listing_id').notNull(),
    aspectId: text('aspect_id').notNull(),
    sentiment: text('sentiment').notNull(),
    sentimentScore: real('sentiment_score').notNull(),
    confidence: real('confidence').notNull(),
    quote: text('quote').notNull(),
    method: text('method').notNull(),
    extractorVersion: text('extractor_version').notNull(),
    modelId: text('model_id'),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('ux_review_aspect_mentions_review_aspect').on(table.reviewId, table.aspectId),
    index('idx_review_aspect_mentions_listing').on(table.listingId),
    index('idx_review_aspect_mentions_aspect').on(table.aspectId),
  ],
);

/**
 * One background analysis job per listing. Re-enqueueing while a job is
 * running sets `dirty` so the worker runs one more pass after it finishes.
 */
export const reviewAnalysisJobs = sqliteTable(
  'review_analysis_jobs',
  {
    listingId: text('listing_id').primaryKey(),
    status: text('status').notNull().default('queued'),
    totalReviews: integer('total_reviews').notNull().default(0),
    analyzedReviews: integer('analyzed_reviews').notNull().default(0),
    pendingLlmReviews: integer('pending_llm_reviews').notNull().default(0),
    llmStatus: text('llm_status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastError: text('last_error'),
    dirty: integer('dirty').notNull().default(0),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_review_analysis_jobs_status').on(table.status),
    index('idx_review_analysis_jobs_updated').on(table.updatedAt),
  ],
);
