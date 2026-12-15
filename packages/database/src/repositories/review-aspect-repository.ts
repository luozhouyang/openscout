import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import {
  reviewAnalysisJobs,
  reviewAspectExtractions,
  reviewAspectMentions,
  reviews,
} from '../schema/index.ts';

export type ReviewAspectExtractionStatus = 'done' | 'no_aspect' | 'failed';
export type ReviewAspectAnalysisMethod = 'rule' | 'llm';
export type ReviewAnalysisJobStatus = 'queued' | 'running' | 'done' | 'partial' | 'failed';
export type ReviewAnalysisLlmStatus = 'pending' | 'done' | 'not_needed' | 'unavailable' | 'failed';

export interface ReviewAspectExtractionRecord {
  reviewId: string;
  listingId: string;
  contentHash: string;
  extractorVersion: string;
  method: ReviewAspectAnalysisMethod;
  modelId?: string | undefined;
  status: ReviewAspectExtractionStatus;
  confidence?: number | undefined;
  needsLlm: boolean;
  llmEnhanced: boolean;
  llmAttempts: number;
  llmError?: string | undefined;
  analyzedAt: string;
}

export interface ReviewAspectMentionRecord {
  id: string;
  reviewId: string;
  listingId: string;
  aspectId: string;
  sentiment: string;
  sentimentScore: number;
  confidence: number;
  quote: string;
  method: ReviewAspectAnalysisMethod;
  extractorVersion: string;
  modelId?: string | undefined;
  createdAt: string;
}

export interface ReviewAnalysisJobRecord {
  listingId: string;
  status: ReviewAnalysisJobStatus;
  totalReviews: number;
  analyzedReviews: number;
  pendingLlmReviews: number;
  llmStatus: ReviewAnalysisLlmStatus;
  attempts: number;
  lastError?: string | undefined;
  dirty: boolean;
  updatedAt: string;
}

export interface ReplaceReviewExtractionInput {
  extraction: ReviewAspectExtractionRecord;
  mentions: readonly ReviewAspectMentionRecord[];
}

export interface ReviewAnalysisJobPatch {
  status?: ReviewAnalysisJobStatus | undefined;
  totalReviews?: number | undefined;
  analyzedReviews?: number | undefined;
  pendingLlmReviews?: number | undefined;
  llmStatus?: ReviewAnalysisLlmStatus | undefined;
  attempts?: number | undefined;
  lastError?: string | null | undefined;
}

/** Persistence for per-review aspect extractions, mentions and listing jobs. */
export class ReviewAspectRepository {
  constructor(private readonly db: DatabaseClient) {}

  listExtractionsByListing(listingId: string): Map<string, ReviewAspectExtractionRecord> {
    const rows = this.db
      .select()
      .from(reviewAspectExtractions)
      .where(eq(reviewAspectExtractions.listingId, listingId))
      .all();
    return new Map(rows.map((row) => [row.reviewId, toExtraction(row)]));
  }

  listMentionsByListingIds(listingIds: readonly string[]): ReviewAspectMentionRecord[] {
    if (listingIds.length === 0) {
      return [];
    }
    return this.db
      .select()
      .from(reviewAspectMentions)
      .where(inArray(reviewAspectMentions.listingId, [...listingIds]))
      .orderBy(asc(reviewAspectMentions.reviewId), asc(reviewAspectMentions.aspectId))
      .all()
      .map(toMention);
  }

  /**
   * Atomically replaces one review's mentions and updates its extraction row.
   * Re-running a review never leaves stale mentions from an older extractor.
   */
  replaceReviewExtraction(input: ReplaceReviewExtractionInput): void {
    const { extraction, mentions } = input;
    this.db.transaction((tx) => {
      tx.delete(reviewAspectMentions)
        .where(eq(reviewAspectMentions.reviewId, extraction.reviewId))
        .run();
      if (mentions.length > 0) {
        tx.insert(reviewAspectMentions)
          .values(
            mentions.map((mention) => ({
              id: mention.id,
              reviewId: mention.reviewId,
              listingId: mention.listingId,
              aspectId: mention.aspectId,
              sentiment: mention.sentiment,
              sentimentScore: mention.sentimentScore,
              confidence: mention.confidence,
              quote: mention.quote,
              method: mention.method,
              extractorVersion: mention.extractorVersion,
              modelId: mention.modelId ?? null,
              createdAt: mention.createdAt,
            })),
          )
          .run();
      }
      tx.insert(reviewAspectExtractions)
        .values({
          reviewId: extraction.reviewId,
          listingId: extraction.listingId,
          contentHash: extraction.contentHash,
          extractorVersion: extraction.extractorVersion,
          method: extraction.method,
          modelId: extraction.modelId ?? null,
          status: extraction.status,
          confidence: extraction.confidence ?? null,
          needsLlm: extraction.needsLlm ? 1 : 0,
          llmEnhanced: extraction.llmEnhanced ? 1 : 0,
          llmAttempts: extraction.llmAttempts,
          llmError: extraction.llmError ?? null,
          analyzedAt: extraction.analyzedAt,
        })
        .onConflictDoUpdate({
          target: reviewAspectExtractions.reviewId,
          set: {
            listingId: extraction.listingId,
            contentHash: extraction.contentHash,
            extractorVersion: extraction.extractorVersion,
            method: extraction.method,
            modelId: extraction.modelId ?? null,
            status: extraction.status,
            confidence: extraction.confidence ?? null,
            needsLlm: extraction.needsLlm ? 1 : 0,
            llmEnhanced: extraction.llmEnhanced ? 1 : 0,
            llmAttempts: extraction.llmAttempts,
            llmError: extraction.llmError ?? null,
            analyzedAt: extraction.analyzedAt,
          },
        })
        .run();
    });
  }

  markLlmError(reviewIds: readonly string[], message: string): void {
    if (reviewIds.length === 0) {
      return;
    }
    for (const reviewId of reviewIds) {
      this.db
        .update(reviewAspectExtractions)
        .set({
          llmAttempts: sql`${reviewAspectExtractions.llmAttempts} + 1`,
          llmError: message,
        })
        .where(eq(reviewAspectExtractions.reviewId, reviewId))
        .run();
    }
  }

  findJob(listingId: string): ReviewAnalysisJobRecord | undefined {
    const row = this.db
      .select()
      .from(reviewAnalysisJobs)
      .where(eq(reviewAnalysisJobs.listingId, listingId))
      .get();
    return row === undefined ? undefined : toJob(row);
  }

  listJobsByListingIds(listingIds: readonly string[]): ReviewAnalysisJobRecord[] {
    if (listingIds.length === 0) {
      return [];
    }
    return this.db
      .select()
      .from(reviewAnalysisJobs)
      .where(inArray(reviewAnalysisJobs.listingId, [...listingIds]))
      .all()
      .map(toJob);
  }

  enqueueListing(listingId: string, now: string): ReviewAnalysisJobRecord {
    const existing = this.findJob(listingId);
    if (existing === undefined) {
      this.db
        .insert(reviewAnalysisJobs)
        .values({
          listingId,
          status: 'queued',
          totalReviews: 0,
          analyzedReviews: 0,
          pendingLlmReviews: 0,
          llmStatus: 'pending',
          attempts: 0,
          lastError: null,
          dirty: 0,
          updatedAt: now,
        })
        .run();
    } else if (existing.status === 'running') {
      this.db
        .update(reviewAnalysisJobs)
        .set({ dirty: 1, updatedAt: now })
        .where(eq(reviewAnalysisJobs.listingId, listingId))
        .run();
    } else {
      this.db
        .update(reviewAnalysisJobs)
        .set({ status: 'queued', dirty: 0, updatedAt: now })
        .where(eq(reviewAnalysisJobs.listingId, listingId))
        .run();
    }
    return this.findJob(listingId)!;
  }

  claimNextQueued(now: string): ReviewAnalysisJobRecord | undefined {
    const next = this.db
      .select()
      .from(reviewAnalysisJobs)
      .where(eq(reviewAnalysisJobs.status, 'queued'))
      .orderBy(asc(reviewAnalysisJobs.updatedAt), asc(reviewAnalysisJobs.listingId))
      .limit(1)
      .get();
    if (next === undefined) {
      return undefined;
    }
    this.db
      .update(reviewAnalysisJobs)
      .set({ status: 'running', updatedAt: now })
      .where(eq(reviewAnalysisJobs.listingId, next.listingId))
      .run();
    return this.findJob(next.listingId);
  }

  resetRunningJobs(now: string): number {
    const result = this.db
      .update(reviewAnalysisJobs)
      .set({ status: 'queued', updatedAt: now })
      .where(eq(reviewAnalysisJobs.status, 'running'))
      .run();
    return Number(result.changes);
  }

  /** Persists progress while a job is still running (does not clear dirty). */
  updateJobProgress(listingId: string, patch: ReviewAnalysisJobPatch, now: string): void {
    this.db
      .update(reviewAnalysisJobs)
      .set({
        ...(patch.status === undefined ? {} : { status: patch.status }),
        ...(patch.totalReviews === undefined ? {} : { totalReviews: patch.totalReviews }),
        ...(patch.analyzedReviews === undefined ? {} : { analyzedReviews: patch.analyzedReviews }),
        ...(patch.pendingLlmReviews === undefined
          ? {}
          : { pendingLlmReviews: patch.pendingLlmReviews }),
        ...(patch.llmStatus === undefined ? {} : { llmStatus: patch.llmStatus }),
        ...(patch.attempts === undefined ? {} : { attempts: patch.attempts }),
        ...(patch.lastError === undefined ? {} : { lastError: patch.lastError }),
        updatedAt: now,
      })
      .where(eq(reviewAnalysisJobs.listingId, listingId))
      .run();
  }

  /**
   * Writes the finalized pass results. A re-enqueue that arrived while the
   * listing was running leaves `dirty` set, so the job is queued again instead
   * of being reported as settled.
   */
  finishJob(
    listingId: string,
    patch: ReviewAnalysisJobPatch,
    now: string,
  ): ReviewAnalysisJobRecord {
    this.db.transaction((tx) => {
      const current = tx
        .select()
        .from(reviewAnalysisJobs)
        .where(eq(reviewAnalysisJobs.listingId, listingId))
        .get();
      const dirty = current?.dirty === 1;
      tx.update(reviewAnalysisJobs)
        .set({
          ...(patch.status === undefined ? {} : { status: patch.status }),
          ...(patch.totalReviews === undefined ? {} : { totalReviews: patch.totalReviews }),
          ...(patch.analyzedReviews === undefined
            ? {}
            : { analyzedReviews: patch.analyzedReviews }),
          ...(patch.pendingLlmReviews === undefined
            ? {}
            : { pendingLlmReviews: patch.pendingLlmReviews }),
          ...(patch.llmStatus === undefined ? {} : { llmStatus: patch.llmStatus }),
          ...(patch.attempts === undefined ? {} : { attempts: patch.attempts }),
          ...(patch.lastError === undefined ? {} : { lastError: patch.lastError }),
          ...(dirty ? { status: 'queued', dirty: 0 } : {}),
          updatedAt: now,
        })
        .where(eq(reviewAnalysisJobs.listingId, listingId))
        .run();
    });
    return this.findJob(listingId)!;
  }

  listListingsWithReviews(): string[] {
    const rows = this.db
      .selectDistinct({ listingId: reviews.listingId })
      .from(reviews)
      .orderBy(asc(reviews.listingId))
      .all();
    return rows.map((row) => row.listingId);
  }

  /** Listings whose rule pass finished but whose optional LLM pass still waits. */
  listListingsNeedingLlm(): string[] {
    const rows = this.db
      .select({ listingId: reviewAnalysisJobs.listingId })
      .from(reviewAnalysisJobs)
      .where(
        and(
          sql`${reviewAnalysisJobs.pendingLlmReviews} > 0`,
          inArray(reviewAnalysisJobs.status, ['queued', 'running', 'done', 'partial', 'failed']),
        ),
      )
      .all();
    return rows.map((row) => row.listingId);
  }
}

type ExtractionRow = typeof reviewAspectExtractions.$inferSelect;
type MentionRow = typeof reviewAspectMentions.$inferSelect;
type JobRow = typeof reviewAnalysisJobs.$inferSelect;

function toExtraction(row: ExtractionRow): ReviewAspectExtractionRecord {
  return {
    reviewId: row.reviewId,
    listingId: row.listingId,
    contentHash: row.contentHash,
    extractorVersion: row.extractorVersion,
    method: row.method as ReviewAspectAnalysisMethod,
    ...(row.modelId === null ? {} : { modelId: row.modelId }),
    status: row.status as ReviewAspectExtractionStatus,
    ...(row.confidence === null ? {} : { confidence: row.confidence }),
    needsLlm: row.needsLlm === 1,
    llmEnhanced: row.llmEnhanced === 1,
    llmAttempts: row.llmAttempts,
    ...(row.llmError === null ? {} : { llmError: row.llmError }),
    analyzedAt: row.analyzedAt,
  };
}

function toMention(row: MentionRow): ReviewAspectMentionRecord {
  return {
    id: row.id,
    reviewId: row.reviewId,
    listingId: row.listingId,
    aspectId: row.aspectId,
    sentiment: row.sentiment,
    sentimentScore: row.sentimentScore,
    confidence: row.confidence,
    quote: row.quote,
    method: row.method as ReviewAspectAnalysisMethod,
    extractorVersion: row.extractorVersion,
    ...(row.modelId === null ? {} : { modelId: row.modelId }),
    createdAt: row.createdAt,
  };
}

function toJob(row: JobRow): ReviewAnalysisJobRecord {
  return {
    listingId: row.listingId,
    status: row.status as ReviewAnalysisJobStatus,
    totalReviews: row.totalReviews,
    analyzedReviews: row.analyzedReviews,
    pendingLlmReviews: row.pendingLlmReviews,
    llmStatus: row.llmStatus as ReviewAnalysisLlmStatus,
    attempts: row.attempts,
    ...(row.lastError === null ? {} : { lastError: row.lastError }),
    dirty: row.dirty === 1,
    updatedAt: row.updatedAt,
  };
}
