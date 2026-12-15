import { describe, expect, it, vi } from 'vitest';

import { KeywordBackfillService } from './keyword-backfill-service.ts';

const payload = (records: Array<{ externalId: string }>, platform = 'etsy') => ({
  taskId: 't1::etsy',
  platform,
  action: 'search',
  pageUrl: 'https://www.etsy.com/search?q=mug',
  records,
  extractedAt: '2026-12-14T10:00:00.000Z',
  warnings: [],
});

function harness(overrides: Record<string, unknown> = {}) {
  const linkCollectedListings = vi.fn(() => ({
    listingsScanned: 2,
    keywordsCreated: 1,
    linksCreated: 2,
    linksConfirmed: 1,
    linksProposed: 1,
  }));
  const service = new KeywordBackfillService({
    research: {
      listSearchTasks: () => [
        {
          id: 't1',
          input: { goal: 'ceramic mug', platforms: ['etsy'], mode: 'search' },
          status: 'completed',
          name: 'ceramic mug',
          platforms: ['etsy'],
          progress: 1,
          createdAt: '2026-12-14T10:00:00.000Z',
        },
        {
          id: 'quick:abc',
          input: { goal: 'quick add', platforms: ['etsy'] },
          status: 'completed',
          name: 'quick',
          platforms: ['etsy'],
          progress: 1,
          createdAt: '2026-12-14T10:00:00.000Z',
        },
        {
          id: 't3',
          input: { goal: 'review task', platforms: ['etsy'], mode: 'reviews' },
          status: 'completed',
          name: 'reviews',
          platforms: ['etsy'],
          progress: 1,
          createdAt: '2026-12-14T10:00:00.000Z',
        },
      ],
    },
    chunks: {
      listByTaskPrefix: (taskId: string) =>
        taskId === 't1'
          ? [
              {
                id: 'c1',
                taskId: 't1::etsy',
                pageIndex: 0,
                chunkIndex: 0,
                payload: payload([{ externalId: 'e1' }, { externalId: 'e2' }]),
                hash: 'h1',
                attemptCount: 0,
                createdAt: '2026-12-14T10:00:00.000Z',
              },
              {
                id: 'c2',
                taskId: 't1::etsy',
                pageIndex: 0,
                chunkIndex: 1,
                payload: payload([{ externalId: 'e2' }, { externalId: 'e3' }]),
                hash: 'h2',
                attemptCount: 0,
                createdAt: '2026-12-14T10:00:01.000Z',
              },
            ]
          : [],
    },
    products: { linkCollectedListings } as never,
    ...overrides,
  });
  return { service, linkCollectedListings };
}

describe('KeywordBackfillService', () => {
  it('extracts externalIds from search chunks, deduplicates and calls linkCollectedListings', () => {
    const h = harness();
    const result = h.service.backfill({ dryRun: true });
    expect(result.tasksScanned).toBe(1);
    expect(result.tasksWithChunks).toBe(1);
    expect(result.listingsScanned).toBe(3);
    expect(h.linkCollectedListings).toHaveBeenCalledWith({
      term: 'ceramic mug',
      platform: 'etsy',
      listingExternalIds: ['e1', 'e2', 'e3'],
      dryRun: true,
    });
    expect(result.keywordsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
  });

  it('counts keywordsCreated once in dryRun across multiple platforms for the same term', () => {
    const h = harness({
      chunks: {
        listByTaskPrefix: (taskId: string) =>
          taskId === 't1'
            ? [
                {
                  id: 'c1',
                  taskId: 't1::etsy',
                  pageIndex: 0,
                  chunkIndex: 0,
                  payload: payload([{ externalId: 'e1' }], 'etsy'),
                  hash: 'h1',
                  attemptCount: 0,
                  createdAt: '2026-12-14T10:00:00.000Z',
                },
                {
                  id: 'c2',
                  taskId: 't1::amazon',
                  pageIndex: 0,
                  chunkIndex: 0,
                  payload: payload([{ externalId: 'a1' }], 'amazon'),
                  hash: 'h2',
                  attemptCount: 0,
                  createdAt: '2026-12-14T10:00:01.000Z',
                },
              ]
            : [],
      },
      products: {
        linkCollectedListings: vi.fn(() => ({
          listingsScanned: 1,
          keywordsCreated: 1,
          linksCreated: 1,
          linksConfirmed: 1,
          linksProposed: 0,
        })),
      } as never,
    });
    const result = h.service.backfill({ dryRun: true });
    expect(result.keywordsCreated).toBe(1);
    expect(result.linksCreated).toBe(2);
  });

  it('ignores quick/session/review tasks and collects warnings for invalid payloads', () => {
    const h = harness({
      research: {
        listSearchTasks: () => [
          {
            id: 'session:1',
            input: { goal: 'capture', platforms: ['etsy'] },
            status: 'completed',
            name: 's',
            platforms: ['etsy'],
            progress: 1,
            createdAt: '2026-12-14T10:00:00.000Z',
          },
          {
            id: 't1',
            input: { goal: 'mug', platforms: ['etsy'], mode: 'search' },
            status: 'completed',
            name: 'mug',
            platforms: ['etsy'],
            progress: 1,
            createdAt: '2026-12-14T10:00:00.000Z',
          },
        ],
      },
      chunks: {
        listByTaskPrefix: (taskId: string) =>
          taskId === 't1'
            ? [
                {
                  id: 'c1',
                  taskId: 't1::etsy',
                  pageIndex: 0,
                  chunkIndex: 0,
                  payload: { bad: true },
                  hash: 'h1',
                  attemptCount: 0,
                  createdAt: '2026-12-14T10:00:00.000Z',
                },
              ]
            : [],
      },
    });
    const result = h.service.backfill();
    expect(result.tasksScanned).toBe(1);
    expect(result.tasksWithChunks).toBe(1);
    expect(result.warnings).toContain('invalid_chunk_payload');
    expect(h.linkCollectedListings).not.toHaveBeenCalled();
  });
});
