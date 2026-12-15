import {
  createDatabase,
  ReviewAspectRepository,
  ReviewRepository,
  reviews as reviewsTable,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ReviewAnalysisService, type ReviewAspectLlmClient } from './review-analysis-service.ts';

let handle: ReturnType<typeof createDatabase>;
let reviews: ReviewRepository;
let aspects: ReviewAspectRepository;
let service: ReviewAnalysisService;
let nextId: number;

function addReview(input: {
  id: string;
  listingId?: string;
  rating?: number;
  content: string;
}): void {
  handle.db
    .insert(reviewsTable)
    .values({
      id: input.id,
      listingId: input.listingId ?? 'l1',
      externalId: input.id,
      rating: input.rating ?? 5,
      content: input.content,
      language: null,
      country: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      collectedAt: '2026-12-02T00:00:00.000Z',
      evidenceId: null,
    })
    .run();
}

function fakeLlm(
  handler: (prompt: string) => Promise<{ text: string; modelId: string } | undefined>,
): ReviewAspectLlmClient & { complete: ReturnType<typeof vi.fn> } {
  const complete = vi.fn(handler);
  return { complete };
}

function reviewsFromPrompt(prompt: string): Array<{ reviewId: string; content: string }> {
  const match = /<untrusted-data>\n([\s\S]*?)\n<\/untrusted-data>/.exec(prompt);
  if (match?.[1] === undefined) return [];
  return JSON.parse(match[1]) as Array<{ reviewId: string; content: string }>;
}

function successResponse(prompt: string): { text: string; modelId: string } {
  const batch = reviewsFromPrompt(prompt);
  return {
    modelId: 'test:model',
    text: JSON.stringify({
      results: batch.map((review) => ({
        reviewId: review.reviewId,
        aspects: [
          {
            aspectId: 'size_fit',
            sentiment: 'negative',
            sentimentScore: -0.8,
            confidence: 0.9,
            quote: review.content.includes('buy again') ? 'buy again' : 'size',
          },
        ],
      })),
    }),
  };
}

function createService(llm?: ReviewAspectLlmClient): ReviewAnalysisService {
  return new ReviewAnalysisService({
    reviews,
    aspects,
    ...(llm === undefined ? {} : { llm }),
    now: () => '2026-12-15T10:00:00.000Z',
    createId: () => `id-${(nextId += 1)}`,
  });
}

beforeEach(() => {
  // Both imports resolve to the same factory; kept explicit so the test setup
  // mirrors the other core service tests.
  handle = createDatabase({ path: ':memory:', runMigrations: true });
  reviews = new ReviewRepository(handle.db);
  aspects = new ReviewAspectRepository(handle.db);
  nextId = 0;
});

afterEach(() => {
  service?.dispose();
  handle.close();
});

describe('ReviewAnalysisService rule pass', () => {
  it('persists deterministic aspects and aggregates progress for a listing', async () => {
    addReview({ id: 'r1', content: 'The fabric is very soft and comfortable.', rating: 5 });
    addReview({ id: 'r2', content: 'The box was damaged.', rating: 1 });
    service = createService();

    service.enqueueListing('l1');
    await service.whenIdle();

    const mentions = aspects.listMentionsByListingIds(['l1']);
    expect(mentions.map((mention) => mention.aspectId).sort()).toEqual([
      'function_ease',
      'packaging',
      'quality_material',
    ]);
    expect(mentions.every((mention) => mention.method === 'rule')).toBe(true);
    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'done',
      analyzedReviews: 2,
      totalReviews: 2,
      pendingLlmReviews: 0,
      method: 'rule',
      llmStatus: 'not_needed',
    });
  });

  it('re-analyzes a review when its content changes and drops stale mentions', async () => {
    addReview({ id: 'r1', content: 'The fabric is very soft.', rating: 5 });
    service = createService();
    service.enqueueListing('l1');
    await service.whenIdle();
    expect(aspects.listMentionsByListingIds(['l1']).map((m) => m.aspectId)).toContain(
      'quality_material',
    );

    handle.sqlite
      .prepare('UPDATE reviews SET content = ?, rating = ? WHERE id = ?')
      .run('The box was damaged.', 1, 'r1');
    service.enqueueListing('l1');
    await service.whenIdle();

    expect(aspects.listMentionsByListingIds(['l1']).map((m) => m.aspectId)).toEqual(['packaging']);
  });

  it('returns idle when no job has been enqueued for the listing', () => {
    service = createService();
    expect(service.summarizeListings(['missing'])).toMatchObject({
      status: 'idle',
      analyzedReviews: 0,
      totalReviews: 0,
    });
  });
});

describe('ReviewAnalysisService background LLM pass', () => {
  it('does not block review ingestion while the LLM batch is pending', async () => {
    addReview({ id: 'r1', content: 'The size is as listed.', rating: 1 });
    let resolveLlm!: (value: { text: string; modelId: string } | undefined) => void;
    const llm = fakeLlm(
      () =>
        new Promise((resolve) => {
          resolveLlm = resolve;
        }),
    );
    service = createService(llm);

    service.handleReviewsIngested({
      taskId: 'task-1',
      platform: 'etsy',
      reviewIds: ['r1'],
      listingIds: ['l1'],
    });

    // The call returned while the model promise is still pending; the rule
    // mention is already readable.
    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'running',
      analyzedReviews: 1,
      totalReviews: 1,
      pendingLlmReviews: 1,
    });
    expect(aspects.listMentionsByListingIds(['l1'])).toHaveLength(1);

    resolveLlm({
      modelId: 'test:model',
      text: JSON.stringify({
        results: [
          {
            reviewId: 'r1',
            aspects: [
              {
                aspectId: 'size_fit',
                sentiment: 'negative',
                sentimentScore: -0.9,
                confidence: 0.95,
                quote: 'size',
              },
            ],
          },
        ],
      }),
    });
    await service.whenIdle();

    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'done',
      method: 'rule+llm',
      llmStatus: 'done',
      pendingLlmReviews: 0,
    });
    expect(aspects.listMentionsByListingIds(['l1'])[0]).toMatchObject({
      aspectId: 'size_fit',
      method: 'llm',
      modelId: 'test:model',
    });
  });

  it('batches low-coverage reviews and enriches all of them', async () => {
    for (let index = 0; index < 25; index += 1) {
      addReview({ id: `r${index}`, content: 'Would buy again.', rating: 5 });
    }
    const llm = fakeLlm(async (prompt) => successResponse(prompt));
    service = createService(llm);

    service.enqueueListing('l1');
    await service.whenIdle();

    expect(llm.complete).toHaveBeenCalledTimes(2);
    expect(reviewsFromPrompt(llm.complete.mock.calls[0]![0] as string)).toHaveLength(20);
    expect(reviewsFromPrompt(llm.complete.mock.calls[1]![0] as string)).toHaveLength(5);
    const mentions = aspects.listMentionsByListingIds(['l1']);
    expect(mentions).toHaveLength(25);
    expect(mentions.every((mention) => mention.method === 'llm')).toBe(true);
    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'done',
      method: 'rule+llm',
      llmStatus: 'done',
      pendingLlmReviews: 0,
      analyzedReviews: 25,
    });
  });

  it('preserves rule results when the LLM fails and retries later', async () => {
    addReview({ id: 'r1', content: 'The size is as listed.', rating: 1 });
    const llm = fakeLlm(async () => {
      throw new Error('Provider timed out');
    });
    service = createService(llm);

    service.enqueueListing('l1');
    await service.whenIdle();

    expect(aspects.listMentionsByListingIds(['l1'])).toEqual([
      expect.objectContaining({ aspectId: 'size_fit', method: 'rule' }),
    ]);
    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'partial',
      llmStatus: 'failed',
      pendingLlmReviews: 1,
    });
    expect(service.summarizeListings(['l1']).warnings).toContain('product.reviewAnalysisLlmFailed');

    llm.complete.mockImplementation(async (prompt: string) => successResponse(prompt));
    service.retryPendingLlm();
    await service.whenIdle();

    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'done',
      llmStatus: 'done',
      method: 'rule+llm',
      pendingLlmReviews: 0,
    });
    expect(aspects.listMentionsByListingIds(['l1'])[0]?.method).toBe('llm');
  });

  it('reports unavailable LLM without losing base analysis and retries after a provider appears', async () => {
    addReview({ id: 'r1', content: 'The size is as listed.', rating: 1 });
    const llm = fakeLlm(async () => undefined);
    service = createService(llm);

    service.enqueueListing('l1');
    await service.whenIdle();

    expect(service.summarizeListings(['l1'])).toMatchObject({
      status: 'done',
      llmStatus: 'unavailable',
      pendingLlmReviews: 1,
    });
    expect(service.summarizeListings(['l1']).warnings).toContain(
      'product.reviewAnalysisLlmUnavailable',
    );
    expect(aspects.listMentionsByListingIds(['l1'])[0]?.method).toBe('rule');

    llm.complete.mockImplementation(async (prompt: string) => successResponse(prompt));
    service.retryPendingLlm();
    await service.whenIdle();
    expect(service.summarizeListings(['l1']).llmStatus).toBe('done');
  });
});
