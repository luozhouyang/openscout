import { createHash } from 'node:crypto';

import type { ReviewAnalysisState } from '@product-scout/contracts';
import {
  type ReviewAnalysisJobRecord,
  type ReviewAspectExtractionRecord,
  type ReviewAspectMentionRecord,
  type ReviewAspectRepository,
  type ReviewRecord,
  type ReviewRepository,
} from '@product-scout/database';
import {
  REVIEW_ASPECT_EXTRACTOR_VERSION,
  aggregateReviewAspects,
  buildReviewAspectLlmPrompt,
  extractReviewAspects,
  parseReviewAspectLlmResponse,
  type ReviewAspectLlmParsedReview,
} from '@product-scout/intelligence';
import { newId } from '@product-scout/shared';
import type { TaskScheduler } from '@product-scout/task-engine';

import type { EventBus } from '../events/event-bus.ts';

/** Text completion used by the optional LLM aspect pass. */
export interface ReviewAspectLlmClient {
  /**
   * Returns the raw model response, or undefined when no enabled AI provider is
   * configured. Provider/network failures throw and are recorded on the job.
   */
  complete(prompt: string): Promise<{ text: string; modelId: string } | undefined>;
}

/** One review batch persisted by a collection chunk. */
export interface CollectedReviewBatch {
  taskId: string;
  platform: string;
  reviewIds: string[];
  listingIds: string[];
}

export interface ReviewAnalysisServiceDeps {
  reviews: ReviewRepository;
  aspects: ReviewAspectRepository;
  /** Optional so tests and environments without an AI provider still work. */
  llm?: ReviewAspectLlmClient | undefined;
  scheduler?: Pick<TaskScheduler, 'schedule'> | undefined;
  events?: EventBus | undefined;
  now?: (() => string) | undefined;
  createId?: (() => string) | undefined;
}

const LLM_BATCH_SIZE = 20;
const LLM_BATCH_CHAR_BUDGET = 8_000;
const MAX_ERROR_LENGTH = 240;

/**
 * Background review aspect analysis.
 *
 * Collection only enqueues a listing and returns. A single process-wide loop
 * claims queued listings, runs the deterministic rule pass first, then (when an
 * AI provider is available) batches low-coverage reviews through the LLM. Rule
 * results are always persisted before the optional LLM step, so an unavailable
 * or failing provider never hides the base analysis.
 */
export class ReviewAnalysisService {
  private readonly deps: ReviewAnalysisServiceDeps;
  private readonly scheduler: Pick<TaskScheduler, 'schedule'>;
  private readonly nowIso: () => string;
  private readonly createId: () => string;
  private loopPromise: Promise<void> | undefined;
  private disposed = false;

  constructor(deps: ReviewAnalysisServiceDeps) {
    this.deps = deps;
    this.scheduler = deps.scheduler ?? { schedule: async (_resource, work) => work() };
    this.nowIso = deps.now ?? (() => new Date().toISOString());
    this.createId = deps.createId ?? (() => newId());
  }

  /**
   * Recovers interrupted jobs and analyzes existing reviews once. Safe to call
   * more than once; already-current reviews are skipped by the content hash.
   */
  start(): void {
    if (this.disposed) return;
    this.deps.aspects.resetRunningJobs(this.nowIso());
    try {
      for (const listingId of this.deps.aspects.listListingsWithReviews()) {
        this.deps.aspects.enqueueListing(listingId, this.nowIso());
      }
    } catch (error) {
      console.error('[review-analysis] failed to enqueue existing reviews', error);
    }
    this.kick();
  }

  /** Re-enqueues scopes whose optional LLM pass was unavailable or failed. */
  retryPendingLlm(): void {
    if (this.disposed) return;
    try {
      for (const listingId of this.deps.aspects.listListingsNeedingLlm()) {
        this.deps.aspects.enqueueListing(listingId, this.nowIso());
      }
    } catch (error) {
      console.error('[review-analysis] failed to enqueue pending LLM reviews', error);
    }
    this.kick();
  }

  /**
   * Called after a review chunk commits. It only persists job rows and starts
   * the loop; it never waits on extraction or the model.
   */
  handleReviewsIngested(batch: CollectedReviewBatch): void {
    if (this.disposed) return;
    try {
      for (const listingId of new Set(batch.listingIds)) {
        this.deps.aspects.enqueueListing(listingId, this.nowIso());
      }
    } catch (error) {
      console.error('[review-analysis] failed to enqueue ingested reviews', error);
      return;
    }
    this.kick();
  }

  /** Explicit enqueue, e.g. when a caller wants to retry one listing. */
  enqueueListing(listingId: string): void {
    if (this.disposed) return;
    this.deps.aspects.enqueueListing(listingId, this.nowIso());
    this.kick();
  }

  /** Resolves after the current analysis loop has drained. Primarily for tests. */
  async whenIdle(): Promise<void> {
    while (this.loopPromise !== undefined) {
      await this.loopPromise;
    }
  }

  dispose(): void {
    this.disposed = true;
  }

  /** Aggregates persisted job rows for a product/listing summary request. */
  summarizeListings(listingIds: readonly string[]): ReviewAnalysisState {
    const jobs = this.deps.aspects.listJobsByListingIds([...new Set(listingIds)]);
    if (jobs.length === 0) {
      return {
        status: 'idle',
        analyzedReviews: 0,
        totalReviews: 0,
        pendingLlmReviews: 0,
        method: 'rule',
        llmStatus: 'not_needed',
        warnings: [],
      };
    }

    const totalReviews = jobs.reduce((sum, job) => sum + job.totalReviews, 0);
    const analyzedReviews = jobs.reduce(
      (sum, job) => sum + Math.min(job.analyzedReviews, job.totalReviews),
      0,
    );
    const pendingLlmReviews = jobs.reduce((sum, job) => sum + job.pendingLlmReviews, 0);
    const status = aggregateStatus(jobs);
    const llmStatus = aggregateLlmStatus(jobs, pendingLlmReviews);
    const updatedAt = jobs
      .map((job) => job.updatedAt)
      .sort()
      .at(-1);
    const warnings: string[] = [];
    if (status === 'failed') warnings.push('product.reviewAnalysisFailed');
    if (llmStatus === 'failed') warnings.push('product.reviewAnalysisLlmFailed');
    if (llmStatus === 'unavailable' && pendingLlmReviews > 0) {
      warnings.push('product.reviewAnalysisLlmUnavailable');
    }
    return {
      status,
      analyzedReviews,
      totalReviews,
      pendingLlmReviews,
      method: jobs.some((job) => job.llmStatus === 'done') ? 'rule+llm' : 'rule',
      llmStatus,
      ...(updatedAt === undefined ? {} : { updatedAt }),
      warnings,
    };
  }

  private kick(): void {
    if (this.disposed) return;
    if (this.loopPromise !== undefined) {
      return;
    }
    this.loopPromise = this.scheduler
      .schedule('cpu_analysis', async () => this.runLoop())
      .catch((error: unknown) => {
        console.error('[review-analysis] background loop failed', error);
      })
      .finally(() => {
        this.loopPromise = undefined;
        // A review may have arrived while the last scope was finishing. One
        // extra pass picks up jobs that were made dirty during shutdown.
        if (!this.disposed) {
          const next = this.deps.aspects.claimNextQueued(this.nowIso());
          if (next !== undefined) {
            this.deps.aspects.enqueueListing(next.listingId, this.nowIso());
            this.kick();
          }
        }
      });
  }

  private async runLoop(): Promise<void> {
    for (;;) {
      const job = this.deps.aspects.claimNextQueued(this.nowIso());
      if (job === undefined) return;
      try {
        await this.processListing(job);
      } catch (error) {
        const message = errorMessage(error);
        const current = this.deps.aspects.findJob(job.listingId);
        this.deps.aspects.finishJob(
          job.listingId,
          {
            status: current !== undefined && current.analyzedReviews > 0 ? 'partial' : 'failed',
            attempts: (current?.attempts ?? job.attempts) + 1,
            lastError: message,
          },
          this.nowIso(),
        );
        this.emitUpdated(job.listingId, 'partial');
        console.error('[review-analysis] failed to analyze listing', job.listingId, message);
      }
    }
  }

  private async processListing(job: ReviewAnalysisJobRecord): Promise<void> {
    const listingId = job.listingId;
    const reviews = this.deps.reviews.listByListing(listingId);
    const extractions = this.deps.aspects.listExtractionsByListing(listingId);
    const now = this.nowIso();
    let llmCandidates: ReviewRecord[] = [];

    // Rule pass: deterministic, local and independent of the LLM.
    for (const review of reviews) {
      const contentHash = hashContent(review.content);
      const existing = extractions.get(review.id);
      if (
        existing !== undefined &&
        existing.contentHash === contentHash &&
        existing.extractorVersion === REVIEW_ASPECT_EXTRACTOR_VERSION
      ) {
        if (existing.needsLlm && !existing.llmEnhanced) {
          llmCandidates.push(review);
        }
        continue;
      }

      const result = extractReviewAspects({
        id: review.id,
        content: review.content,
        rating: review.rating,
      });
      const extraction: ReviewAspectExtractionRecord = {
        reviewId: review.id,
        listingId: review.listingId,
        contentHash,
        extractorVersion: REVIEW_ASPECT_EXTRACTOR_VERSION,
        method: 'rule',
        status: result.mentions.length === 0 ? 'no_aspect' : 'done',
        confidence: result.confidence,
        needsLlm: result.needsLlm,
        llmEnhanced: false,
        llmAttempts: 0,
        analyzedAt: now,
      };
      const mentions = result.mentions.map((mention) =>
        toMentionRecord(review, mention, 'rule', REVIEW_ASPECT_EXTRACTOR_VERSION, now, () =>
          this.createId(),
        ),
      );
      this.deps.aspects.replaceReviewExtraction({ extraction, mentions });
      extractions.set(review.id, extraction);
      if (result.needsLlm) {
        llmCandidates.push(review);
      }
    }

    this.deps.aspects.updateJobProgress(
      listingId,
      {
        status: 'running',
        totalReviews: reviews.length,
        analyzedReviews: reviews.length,
        pendingLlmReviews: llmCandidates.length,
        llmStatus: llmCandidates.length === 0 ? 'not_needed' : 'pending',
        lastError: null,
      },
      now,
    );

    let llmStatus: ReviewAnalysisState['llmStatus'] =
      llmCandidates.length === 0 ? 'not_needed' : 'pending';
    let llmError: string | undefined;
    let attempts = job.attempts;
    let anyLlmEnhanced = [...extractions.values()].some((entry) => entry.llmEnhanced);

    if (llmCandidates.length > 0 && this.deps.llm === undefined) {
      llmStatus = 'unavailable';
    }

    if (llmCandidates.length > 0 && this.deps.llm !== undefined) {
      for (const batch of batchReviews(llmCandidates)) {
        try {
          const llm = this.deps.llm;
          const response = await this.scheduler.schedule('llm', () =>
            llm.complete(buildReviewAspectLlmPrompt(batch)),
          );
          if (response === undefined) {
            llmStatus = 'unavailable';
            break;
          }
          const parsed = parseReviewAspectLlmResponse(response.text, batch);
          for (const review of batch) {
            const item = parsed.get(review.id);
            if (item === undefined) continue;
            const current = extractions.get(review.id);
            if (current === undefined) continue;
            const extraction: ReviewAspectExtractionRecord = {
              ...current,
              method: 'llm',
              modelId: response.modelId,
              status: item.mentions.length === 0 ? 'no_aspect' : 'done',
              confidence: item.confidence,
              needsLlm: false,
              llmEnhanced: true,
              llmError: undefined,
              analyzedAt: this.nowIso(),
            };
            const mentions = item.mentions.map((mention) =>
              toMentionRecordFromLlm(
                review,
                mention,
                response.modelId,
                REVIEW_ASPECT_EXTRACTOR_VERSION,
                extraction.analyzedAt,
                () => this.createId(),
              ),
            );
            this.deps.aspects.replaceReviewExtraction({ extraction, mentions });
            extractions.set(review.id, extraction);
            anyLlmEnhanced = true;
          }
        } catch (error) {
          llmError = errorMessage(error);
          this.deps.aspects.markLlmError(
            batch.map((review) => review.id),
            llmError,
          );
          llmStatus = 'failed';
          attempts += 1;
          break;
        }
      }

      const remaining = llmCandidates.filter(
        (review) => extractions.get(review.id)?.llmEnhanced !== true,
      );
      if (remaining.length === 0) {
        llmStatus = anyLlmEnhanced ? 'done' : llmStatus;
      } else if (llmError === undefined && llmStatus !== 'unavailable') {
        // The model answered but omitted some reviews; keep them pending for a
        // later retry instead of inventing aspects.
        llmStatus = 'pending';
      }
    }

    const pendingLlmReviews = llmCandidates.filter(
      (review) => extractions.get(review.id)?.llmEnhanced !== true,
    ).length;
    if (pendingLlmReviews === 0 && llmCandidates.length === 0) {
      llmStatus = anyLlmEnhanced ? 'done' : 'not_needed';
    }

    const jobStatus = llmError !== undefined ? 'partial' : 'done';
    const finished = this.deps.aspects.finishJob(
      listingId,
      {
        status: jobStatus,
        totalReviews: reviews.length,
        analyzedReviews: reviews.length,
        pendingLlmReviews,
        llmStatus,
        attempts,
        lastError: llmError ?? null,
      },
      this.nowIso(),
    );
    this.emitUpdated(listingId, finished.status);
  }

  private emitUpdated(listingId: string, status: ReviewAnalysisState['status']): void {
    this.deps.events?.emit('products.reviewAnalysis.updated', {
      listingIds: [listingId],
      status,
      updatedAt: this.nowIso(),
    });
  }
}

function aggregateStatus(jobs: readonly ReviewAnalysisJobRecord[]): ReviewAnalysisState['status'] {
  if (jobs.some((job) => job.status === 'running')) return 'running';
  if (jobs.some((job) => job.status === 'queued')) return 'queued';
  if (jobs.some((job) => job.status === 'failed')) return 'failed';
  if (jobs.some((job) => job.status === 'partial')) return 'partial';
  return 'done';
}

function aggregateLlmStatus(
  jobs: readonly ReviewAnalysisJobRecord[],
  pendingLlmReviews: number,
): ReviewAnalysisState['llmStatus'] {
  if (jobs.some((job) => job.llmStatus === 'failed')) return 'failed';
  if (jobs.some((job) => job.llmStatus === 'unavailable') && pendingLlmReviews > 0) {
    return 'unavailable';
  }
  if (jobs.some((job) => job.llmStatus === 'pending') || pendingLlmReviews > 0) return 'pending';
  if (jobs.some((job) => job.llmStatus === 'done')) return 'done';
  return 'not_needed';
}

function hashContent(content: string): string {
  return createHash('sha256').update(content).digest('hex').slice(0, 32);
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/\s+/g, ' ').trim().slice(0, MAX_ERROR_LENGTH) || 'Review analysis failed';
}

function batchReviews(reviews: readonly ReviewRecord[]): ReviewRecord[][] {
  const batches: ReviewRecord[][] = [];
  let current: ReviewRecord[] = [];
  let currentChars = 0;
  for (const review of reviews) {
    const chars = Math.min(review.content.length, 4_000);
    if (
      current.length > 0 &&
      (current.length >= LLM_BATCH_SIZE || currentChars + chars > LLM_BATCH_CHAR_BUDGET)
    ) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(review);
    currentChars += chars;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function toMentionRecord(
  review: ReviewRecord,
  mention: ReturnType<typeof extractReviewAspects>['mentions'][number],
  method: 'rule' | 'llm',
  extractorVersion: string,
  createdAt: string,
  createId: () => string,
): ReviewAspectMentionRecord {
  return {
    id: createId(),
    reviewId: review.id,
    listingId: review.listingId,
    aspectId: mention.aspectId,
    sentiment: mention.sentiment,
    sentimentScore: mention.sentimentScore,
    confidence: mention.confidence,
    quote: mention.quote,
    method,
    extractorVersion,
    createdAt,
  };
}

function toMentionRecordFromLlm(
  review: ReviewRecord,
  mention: ReviewAspectLlmParsedReview['mentions'][number],
  modelId: string,
  extractorVersion: string,
  createdAt: string,
  createId: () => string,
): ReviewAspectMentionRecord {
  return {
    id: createId(),
    reviewId: review.id,
    listingId: review.listingId,
    aspectId: mention.aspectId,
    sentiment: mention.sentiment,
    sentimentScore: mention.sentimentScore,
    confidence: mention.confidence,
    quote: mention.quote,
    method: 'llm',
    extractorVersion,
    modelId,
    createdAt,
  };
}

/** Re-export for the product analysis service without importing intelligence twice. */
export { aggregateReviewAspects };
