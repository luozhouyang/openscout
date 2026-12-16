import type { CollectResultPayload, QuickCaptureRequest } from '@product-scout/contracts';
import { QuickCollectPayloadSchema } from '@product-scout/contracts';
import { runDataPipeline } from '@product-scout/data-engine';
import {
  CollectionChunkRepository,
  EvidenceRepository,
  KeywordMetricEstimateRepository,
  KeywordRepository,
  KeywordSerpRepository,
  ListingRepository,
  ObservationRepository,
  ProductLinkRepository,
  ProductRepository,
  TaskJobEventRepository,
  SellerRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { AppError } from '@product-scout/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import { EventBus } from '../events/event-bus.ts';
import {
  CollectionService,
  searchUrlFor,
  type CollectionTransport,
  type CollectionTransportRequest,
} from './collection-service.ts';
import { KeywordService } from './keyword-service.ts';
import { SqliteResearchTaskStore } from './research-task-store.ts';

const NOW = '2026-12-07T00:00:00.000Z';

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

function payload(overrides: Partial<CollectResultPayload> = {}): CollectResultPayload {
  return {
    taskId: 'task-1',
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    records: [{ externalId: '123', title: 'Wall art', url: 'https://www.etsy.com/listing/123' }],
    extractedAt: NOW,
    pageIndex: 0,
    chunkIndex: 0,
    totalChunks: 1,
    warnings: [],
    ...overrides,
  };
}

const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';

function quickCaptureRequest(overrides: Partial<QuickCaptureRequest> = {}): QuickCaptureRequest {
  return {
    quickId: QUICK_ID,
    platform: 'etsy',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    targetKind: 'listing',
    title: 'Wall art',
    ...overrides,
  };
}

function quickPayload(overrides: Record<string, unknown> = {}) {
  return QuickCollectPayloadSchema.parse({
    quickId: QUICK_ID,
    platform: 'etsy',
    action: 'listing_detail',
    targetKind: 'listing',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    records: [
      {
        platform: 'etsy',
        externalId: '123',
        title: 'Wall art',
        url: 'https://www.etsy.com/listing/123',
        price: { amount: 24, currency: 'USD' },
        images: [],
      },
    ],
    extractedAt: NOW,
    warnings: [],
    completeness: 0.9,
    ...overrides,
  });
}

let handle: DatabaseHandle;
let events: EventBus;
let service: CollectionService;

beforeEach(() => {
  handle = createTestDatabase();
  events = new EventBus();
  service = new CollectionService({
    database: handle,
    events,
    now: () => new Date(NOW),
    createId: createIds('task'),
  });
});

afterEach(() => {
  handle.close();
});

describe('CollectionService', () => {
  it('creates a pending research task with collection, normalize and persist steps', async () => {
    const task = await service.createTask({
      goal: 'botanical wall art',
      platforms: ['etsy', 'temu'],
    });

    expect(task).toMatchObject({
      status: 'pending',
      platforms: ['etsy', 'temu'],
      progress: 0,
      createdAt: NOW,
    });

    expect(service.steps(task.id).map((step) => step.name)).toEqual([
      'collect_marketplace:etsy',
      'collect_marketplace:temu',
      'normalize',
      'persist',
    ]);
  });

  it('persists an identical chunk once and normalizes its records', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const chunk = payload({ taskId: `${task.id}::etsy` });

    await service.handleResult(chunk);
    await service.handleResult(chunk);

    expect(service.getStoredResultCount(task.id)).toBe(1);
    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(listing?.title).toBe('Wall art');
  });

  it('shares one ingestion promise for concurrent deliveries of the same chunk', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const chunk = payload({ taskId: `${task.id}::etsy` });

    await Promise.all([service.handleResult(chunk), service.handleResult(chunk)]);

    expect(service.getStoredResultCount(task.id)).toBe(1);
    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(listing?.title).toBe('Wall art');
  });

  it('maps platform-scoped extension task ids back to the research task', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy`, chunkIndex: 0 }));
    await service.handleResult(
      payload({
        taskId: `${task.id}::temu`,
        platform: 'temu',
        pageUrl: 'https://www.temu.com/search_result.html?search_key=wall+art',
        chunkIndex: 0,
      }),
    );

    expect(service.getStoredResultCount(task.id)).toBe(2);
  });

  it('emits research.task.progress for every accepted chunk', async () => {
    const progress: unknown[] = [];
    events.on('research.task.progress', (event) => progress.push(event));
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));

    expect(progress).toHaveLength(1);
    expect(progress[0]).toMatchObject({ taskId: task.id, status: 'running' });
  });

  it('completes the task once every collection step reported completion', async () => {
    const updates: unknown[] = [];
    events.on('research.task.updated', (event) => updates.push(event));
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));
    service.handleCompleted(`${task.id}::etsy`);

    expect(service.status(task.id)?.status).toBe('completed');
    expect(service.status(task.id)?.progress).toBe(1);
    expect(service.steps(task.id).every((step) => step.status === 'completed')).toBe(true);
    expect(updates.at(-1)).toMatchObject({ id: task.id, status: 'completed' });
  });

  it('fails the task when the extension reports a failure', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    service.handleFailed(`${task.id}::etsy`, 'EXTRACTION_FAILED: captcha');

    expect(service.status(task.id)).toMatchObject({ status: 'failed', progress: 0 });
    expect(
      service.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'failed', error: 'EXTRACTION_FAILED: captcha' });
  });

  it('rejects invalid payloads before touching the database', async () => {
    await expect(
      service.handleResult({ ...payload(), taskId: '' } as CollectResultPayload),
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });
  });

  it('rejects unsupported platforms before creating task rows', async () => {
    await expect(
      service.createTask({ goal: 'wall art', platforms: ['walmart'] }),
    ).rejects.toMatchObject({ code: 'CONNECTOR_UNSUPPORTED' });

    const count = handle.sqlite.prepare('SELECT COUNT(*) AS count FROM task_jobs').get() as {
      count: number;
    };
    expect(count.count).toBe(0);
  });

  it('builds search URLs from the shared platform catalog', () => {
    expect(searchUrlFor('etsy', 'mug')).toBe('https://www.etsy.com/search?q=mug');
    expect(searchUrlFor(' TEMU ', ' handmade mug ')).toBe(
      'https://www.temu.com/search_result.html?search_key=handmade%20mug',
    );
    expect(searchUrlFor('amazon', 'mug')).toBe('https://www.amazon.com/s?k=mug');
  });

  it('keeps the connector error for platforms outside the catalog', () => {
    expect(() => searchUrlFor('walmart', 'mug')).toThrow(/Unsupported collection platform/);
    expect(() => searchUrlFor('walmart', 'mug')).toThrow(AppError);
  });

  it('creates and dispatches an Amazon search task', async () => {
    const sendTask = vi.fn(async () => ({ taskId: 'ext-amazon', chunkCount: 0 }));
    const amazon = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('amazon'),
    });

    const task = await amazon.createTask({ goal: 'ceramic mug', platforms: ['amazon'] });
    expect(task.platforms).toEqual(['amazon']);
    expect(amazon.steps(task.id).map((step) => step.name)).toEqual([
      'collect_marketplace:amazon',
      'normalize',
      'persist',
    ]);

    await amazon.start(task.id);
    await amazon.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledWith(
      expect.objectContaining({
        platform: 'amazon',
        action: 'search',
        query: 'ceramic mug',
        url: 'https://www.amazon.com/s?k=ceramic%20mug',
      }),
    );
  });

  it('dispatches a link capture as listing_detail with the target url', async () => {
    let sent: CollectionTransportRequest | undefined;
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sent = request;
      return { taskId: 'ext-etsy', chunkCount: 0 };
    });
    const link = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('link'),
    });

    const task = await link.createTask({
      goal: 'https://www.etsy.com/listing/1',
      platforms: ['etsy'],
      mode: 'link',
      url: 'https://www.etsy.com/listing/1',
    });

    await link.start(task.id);
    await link.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledTimes(1);
    expect(sent).toMatchObject({
      taskId: `${task.id}::etsy`,
      platform: 'etsy',
      action: 'listing_detail',
      url: 'https://www.etsy.com/listing/1',
    });
    expect(sent?.query).toBeUndefined();

    const collectStep = link
      .steps(task.id)
      .find((step) => step.name === 'collect_marketplace:etsy');
    expect(collectStep?.input).toMatchObject({
      platform: 'etsy',
      mode: 'link',
      url: 'https://www.etsy.com/listing/1',
    });
  });

  it('dispatches a reviews capture on the reviews url', async () => {
    let sent: CollectionTransportRequest | undefined;
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sent = request;
      return { taskId: 'ext-etsy-reviews', chunkCount: 0 };
    });
    const reviews = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('reviews'),
    });

    const task = await reviews.createTask({
      goal: 'Linen tote reviews',
      platforms: ['etsy'],
      mode: 'reviews',
      url: 'https://www.etsy.com/listing/1',
    });

    await reviews.start(task.id);
    await reviews.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: `${task.id}::etsy`,
        platform: 'etsy',
        action: 'reviews',
        url: 'https://www.etsy.com/listing/1',
        maxPages: 13,
        maxItems: 100,
      }),
    );
    expect(sent?.query).toBeUndefined();
  });

  it('notifies the keyword linker with search results and their market', async () => {
    const onListingsIngested = vi.fn();
    const search = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('keyword'),
      onListingsIngested,
    });

    const task = await search.createTask({
      goal: 'wall art',
      platforms: ['etsy'],
      marketId: 'US',
    });
    await search.handleResult(payload({ taskId: `${task.id}::etsy` }));

    expect(onListingsIngested).toHaveBeenCalledWith({
      taskId: task.id,
      platform: 'etsy',
      term: 'wall art',
      marketId: 'US',
      listingExternalIds: ['123'],
    });
  });

  it('records a keyword snapshot for search results carrying positions', async () => {
    const keywords = new KeywordRepository(handle.db);
    const listings = new ListingRepository(handle.db);
    const evidence = new EvidenceRepository(handle.db);
    const keywordService = new KeywordService({
      keywords,
      serp: new KeywordSerpRepository(handle.db, createIds('snapshot'), () => NOW),
      metrics: new KeywordMetricEstimateRepository(handle.db),
      products: new ProductRepository(handle.db),
      links: new ProductLinkRepository(handle.db),
      listings,
      evidence,
      createId: createIds('keyword'),
      now: () => NOW,
    });
    const search = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('serp-task'),
      keywordSnapshots: {
        recordSearchSnapshot: (input) => keywordService.recordSearchSnapshot(input),
      },
    });

    const task = await search.createTask({
      goal: 'wall art',
      platforms: ['etsy'],
      marketId: 'US',
    });
    await search.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        records: [
          {
            externalId: '123',
            title: 'Wall art',
            url: 'https://www.etsy.com/listing/123',
            searchPosition: 1,
            searchResultType: 'organic',
          },
          {
            externalId: '456',
            title: 'Wall art two',
            url: 'https://www.etsy.com/listing/456',
            searchPosition: 2,
            searchResultType: 'sponsored',
          },
        ],
      }),
    );

    const keyword = keywords.findByTerm('wall art', 'US');
    expect(keyword).toBeDefined();
    const detail = keywordService.get(keyword!.id);
    expect(detail?.snapshots).toHaveLength(1);
    expect(detail?.snapshots[0]).toMatchObject({
      keywordId: keyword!.id,
      platformId: 'etsy',
      marketId: 'US',
      queryText: 'wall art',
      observedAt: NOW,
      sourceTaskId: task.id,
      pageIndex: 0,
    });
    expect(
      detail?.snapshots[0]?.results.map((result) => ({
        position: result.position,
        resultType: result.resultType,
        externalId: result.listingExternalId,
      })),
    ).toEqual([
      { position: 1, resultType: 'organic', externalId: '123' },
      { position: 2, resultType: 'sponsored', externalId: '456' },
    ]);
    expect(detail?.snapshots[0]?.results.every((result) => result.listingId !== undefined)).toBe(
      true,
    );
    const evidenceId = detail?.snapshots[0]?.evidenceId;
    expect(evidenceId).toBeDefined();
    expect(evidence.findById(evidenceId!)).toMatchObject({
      methodology: 'keyword_serp_snapshot',
      sourceId: 'etsy',
      metadata: { taskId: task.id, pageIndex: 0 },
    });
  });

  it('persists task.input.marketId on ingested listings end-to-end', async () => {
    const task = await service.createTask({
      goal: 'wall art',
      platforms: ['etsy'],
      marketId: 'SG',
    });
    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));

    const tagged = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(tagged?.marketId).toBe('SG');
    const row = handle.sqlite
      .prepare(
        "SELECT market_id FROM platform_listings WHERE platform_id = 'etsy' AND external_id = '123'",
      )
      .get() as { market_id: string | null };
    expect(row.market_id).toBe('SG');

    const untaggedTask = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    await service.handleResult(
      payload({
        taskId: `${untaggedTask.id}::etsy`,
        records: [
          {
            externalId: '456',
            title: 'Wall art 2',
            url: 'https://www.etsy.com/listing/456',
          },
        ],
      }),
    );
    const untagged = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '456');
    expect(untagged).toBeDefined();
    expect(untagged?.marketId).toBeUndefined();
  });

  it('does not treat a link capture as a keyword source', async () => {
    const onListingsIngested = vi.fn();
    const link = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('link-keyword'),
      onListingsIngested,
    });

    const task = await link.createTask({
      goal: 'https://www.etsy.com/listing/123',
      platforms: ['etsy'],
      mode: 'link',
      url: 'https://www.etsy.com/listing/123',
    });
    await link.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        pageUrl: 'https://www.etsy.com/listing/123',
      }),
    );

    expect(onListingsIngested).not.toHaveBeenCalled();
  });

  it('still dispatches a keyword search with the built search URL', async () => {
    let sent: CollectionTransportRequest | undefined;
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sent = request;
      return { taskId: 'ext-etsy', chunkCount: 0 };
    });
    const search = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('search'),
    });

    const task = await search.createTask({ goal: 'ceramic mug', platforms: ['etsy'] });

    await search.start(task.id);
    await search.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledTimes(1);
    expect(sent).toMatchObject({
      taskId: `${task.id}::etsy`,
      platform: 'etsy',
      action: 'search',
      query: 'ceramic mug',
      url: 'https://www.etsy.com/search?q=ceramic%20mug',
    });
  });

  it('blocks on a captcha and retries with clearAttention using resume mode', async () => {
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      if (sends.length === 1) {
        throw new AppError('CAPTCHA', 'Solve the captcha before collection can continue');
      }
      return { taskId: request.taskId ?? 'ext-etsy', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('retry'),
    });
    const task = await retrying.createTask({ goal: 'ceramic mug', platforms: ['etsy'] });

    await retrying.start(task.id);
    await retrying.whenIdle(task.id);
    expect(retrying.status(task.id)).toMatchObject({
      status: 'blocked',
      lastFailure: { code: 'CAPTCHA', kind: 'needs_user' },
    });

    const retried = await retrying.retry(task.id);
    expect(retried.status).toBe('running');
    await retrying.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledTimes(2);
    expect(sends[1]).toMatchObject({
      platform: 'etsy',
      mode: 'resume',
      clearAttention: true,
    });
    expect(sends[1]?.rerun).toBeUndefined();
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed', retryCount: 1 });
  });

  it('fails a task permanently on an invalid input failure and can retry with rerun', async () => {
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      if (sends.length === 1) {
        throw new AppError('INVALID_INPUT', 'Unsupported listing page', { retryable: false });
      }
      return { taskId: request.taskId ?? 'ext-etsy', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('permanent'),
    });
    const task = await retrying.createTask({ goal: 'ceramic mug', platforms: ['etsy'] });

    await retrying.start(task.id);
    await retrying.whenIdle(task.id);
    expect(retrying.status(task.id)).toMatchObject({
      status: 'failed',
      lastFailure: { code: 'INVALID_INPUT', kind: 'invalid_input' },
    });

    await retrying.retry(task.id, { mode: 'rerun' });
    await retrying.whenIdle(task.id);
    expect(sends[1]).toMatchObject({ platform: 'etsy', mode: 'rerun', rerun: true });
    expect(retrying.status(task.id)?.status).toBe('completed');
  });

  it('retries only the scheduled platform of a multi-platform task and preserves the completed sibling', async () => {
    const platforms: string[] = [];
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      platforms.push(request.platform);
      sends.push(request);
      if (
        request.platform === 'temu' &&
        sends.filter((entry) => entry.platform === 'temu').length === 1
      ) {
        throw new AppError('RATE_LIMITED', 'Slow down', {
          retryable: true,
          context: { retryAfterMs: 60_000 },
        });
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('multi-retry'),
    });
    const task = await retrying.createTask({
      goal: 'ceramic mug',
      platforms: ['etsy', 'temu'],
    });

    await retrying.start(task.id);
    await retrying.whenIdle(task.id);
    expect(retrying.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'RATE_LIMITED', kind: 'rate_limited' },
    });
    expect(retrying.status(task.id)?.nextAttemptAt).toBeDefined();
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed' });
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'retry_scheduled' });

    await retrying.retry(task.id);
    await retrying.whenIdle(task.id);

    expect(platforms).toEqual(['etsy', 'temu', 'temu']);
    expect(sends.at(-1)).toMatchObject({
      platform: 'temu',
      mode: 'resume',
    });
    expect(sends.at(-1)?.rerun).toBeUndefined();
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed', retryCount: 0 });
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'completed', retryCount: 1 });
  });

  it('dispatches every platform even when the first dispatch rejects and waits for completion', async () => {
    const dispatched: CollectionTransportRequest[] = [];
    let counter = 0;
    const dispatchTask = vi.fn(async (request: CollectionTransportRequest) => {
      dispatched.push(request);
      if (request.platform === 'etsy') {
        throw new AppError('CAPTCHA', 'Solve the captcha');
      }
      counter += 1;
      return {
        taskId: request.taskId ?? 'ext',
        attemptId: request.attemptId ?? `attempt-${counter}`,
        acceptedAt: NOW,
      };
    });
    const sendTask = vi.fn(async () => ({ taskId: 'legacy', chunkCount: 0 }));
    const multipath = new CollectionService({
      database: handle,
      transport: { sendTask, dispatchTask },
      now: () => new Date(NOW),
      createId: createIds('dispatch'),
    });
    const task = await multipath.createTask({ goal: 'ceramic mug', platforms: ['etsy', 'temu'] });

    await multipath.start(task.id);
    await multipath.whenIdle(task.id);

    expect(dispatchTask).toHaveBeenCalledTimes(2);
    expect(dispatched.map((request) => request.platform)).toEqual(['etsy', 'temu']);
    expect(dispatched.every((request) => request.mode === 'start')).toBe(true);
    expect(dispatched.every((request) => typeof request.attemptId === 'string')).toBe(true);
    expect(dispatched.every((request) => request.leaseMs === 60_000)).toBe(true);
    expect(sendTask).not.toHaveBeenCalled();

    expect(
      multipath.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'blocked' });
    expect(
      multipath.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'running' });
    expect(multipath.status(task.id)).toMatchObject({
      status: 'running',
      lastFailure: { code: 'CAPTCHA' },
    });

    multipath.handleCompleted(`${task.id}::temu`);
    expect(multipath.status(task.id)?.status).toBe('blocked');
  });

  it('marks CAPTCHA failures blocked and retries with clearAttention on only the failed platform', async () => {
    const platforms: string[] = [];
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      platforms.push(request.platform);
      sends.push(request);
      if (
        request.platform === 'temu' &&
        sends.filter((entry) => entry.platform === 'temu').length === 1
      ) {
        throw new AppError('CAPTCHA', 'Solve the captcha');
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const blocked = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('blocked'),
    });
    const task = await blocked.createTask({ goal: 'ceramic mug', platforms: ['etsy', 'temu'] });

    await blocked.start(task.id);
    await blocked.whenIdle(task.id);

    expect(blocked.status(task.id)).toMatchObject({
      status: 'blocked',
      lastFailure: { code: 'CAPTCHA', kind: 'needs_user' },
    });
    expect(
      blocked.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed' });
    expect(
      blocked.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'blocked' });

    await blocked.retry(task.id);
    await blocked.whenIdle(task.id);

    expect(platforms).toEqual(['etsy', 'temu', 'temu']);
    expect(sends.at(-1)).toMatchObject({
      platform: 'temu',
      mode: 'resume',
      clearAttention: true,
    });
    expect(blocked.status(task.id)?.status).toBe('completed');
  });

  it('schedules retry with nextAttemptAt for transient and rate-limited failures', async () => {
    const transient = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    service.handleFailure(`${transient.id}::etsy`, {
      code: 'NAVIGATION_TIMEOUT',
      kind: 'transient',
      message: 'page navigation timed out',
      stage: 'collect',
      retryable: true,
      attempt: 1,
      platform: 'etsy',
    });
    const transientTask = service.status(transient.id);
    expect(transientTask).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'NAVIGATION_TIMEOUT', kind: 'transient' },
    });
    expect(transientTask?.nextAttemptAt).toBeDefined();
    expect(
      service.steps(transient.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'retry_scheduled', errorCode: 'NAVIGATION_TIMEOUT' });

    const limited = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    service.handleFailure(`${limited.id}::etsy`, {
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      message: 'Slow down',
      stage: 'collect',
      retryable: true,
      retryAfterMs: 5_000,
      attempt: 1,
      platform: 'etsy',
    });
    const limitedTask = service.status(limited.id);
    expect(limitedTask).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: new Date(Date.parse(NOW) + 5_000).toISOString(),
      lastFailure: { code: 'RATE_LIMITED', kind: 'rate_limited' },
    });
  });

  it('normalizes a legacy rate-limited failure into a scheduled retry instead of a terminal failure', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    service.handleFailed(`${task.id}::etsy`, 'Slow down', 'RATE_LIMITED');

    expect(service.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      nextAttemptAt: new Date(Date.parse(NOW) + 15 * 60_000).toISOString(),
      lastFailure: {
        code: 'RATE_LIMITED',
        kind: 'rate_limited',
        retryable: true,
        message: 'Slow down',
      },
    });
    expect(
      service.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'retry_scheduled', error: 'Slow down', errorCode: 'RATE_LIMITED' });
  });

  it('retry default resume preserves stored chunks and sends resume mode', async () => {
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('resume'),
    });
    const task = await retrying.createTask({ goal: 'wall art', platforms: ['etsy'] });
    new CollectionChunkRepository(handle.db).save({
      id: 'chunk-resume',
      taskId: `${task.id}::etsy`,
      pageIndex: 0,
      chunkIndex: 0,
      payload: payload({ taskId: `${task.id}::etsy` }),
    });
    retrying.handleFailure(`${task.id}::etsy`, {
      code: 'CAPTCHA',
      kind: 'needs_user',
      message: 'Solve the captcha',
      stage: 'collect',
      retryable: false,
      attempt: 1,
      platform: 'etsy',
    });
    expect(retrying.status(task.id)?.status).toBe('blocked');
    expect(retrying.getStoredResultCount(task.id)).toBe(1);

    await retrying.retry(task.id);
    expect(retrying.getStoredResultCount(task.id)).toBe(1);
    await retrying.whenIdle(task.id);

    expect(sends.at(-1)).toMatchObject({ platform: 'etsy', mode: 'resume' });
    expect(sends.at(-1)?.rerun).toBeUndefined();
    expect(retrying.getStoredResultCount(task.id)).toBe(1);
    expect(retrying.status(task.id)?.status).toBe('completed');
  });

  it('retry rerun purges chunks for retried platforms and preserves completed siblings', async () => {
    const platforms: string[] = [];
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      platforms.push(request.platform);
      sends.push(request);
      if (
        request.platform === 'temu' &&
        sends.filter((entry) => entry.platform === 'temu').length === 1
      ) {
        throw new AppError('CAPTCHA', 'Solve the captcha');
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('rerun'),
    });
    const task = await retrying.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });
    const chunks = new CollectionChunkRepository(handle.db);
    chunks.save({
      id: 'chunk-etsy',
      taskId: `${task.id}::etsy`,
      pageIndex: 0,
      chunkIndex: 0,
      payload: payload({ taskId: `${task.id}::etsy` }),
    });
    chunks.save({
      id: 'chunk-temu',
      taskId: `${task.id}::temu`,
      pageIndex: 0,
      chunkIndex: 0,
      payload: payload({ taskId: `${task.id}::temu`, platform: 'temu' }),
    });

    await retrying.start(task.id);
    await retrying.whenIdle(task.id);
    expect(retrying.status(task.id)?.status).toBe('blocked');
    expect(retrying.getStoredResultCount(task.id)).toBe(2);

    await retrying.retry(task.id, { mode: 'rerun' });
    expect(retrying.getStoredResultCount(task.id)).toBe(1);
    await retrying.whenIdle(task.id);

    expect(platforms).toEqual(['etsy', 'temu', 'temu']);
    expect(sends.at(-1)).toMatchObject({
      platform: 'temu',
      mode: 'rerun',
      rerun: true,
    });
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed', retryCount: 0 });
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'completed', retryCount: 1 });
    expect(retrying.status(task.id)?.status).toBe('completed');
  });

  it('retryWaitingTasks still resumes waiting_for_browser tasks', async () => {
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => ({
      taskId: request.taskId ?? 'ext',
      chunkCount: 0,
    }));
    const waiting = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('waiting'),
    });
    const task = await waiting.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running' });
    store.updateTask(task.id, { status: 'waiting_for_browser' });

    expect(await waiting.retryWaitingTasks()).toContain(task.id);
    await waiting.whenIdle(task.id);

    expect(sendTask).toHaveBeenCalledTimes(1);
    expect(waiting.status(task.id)?.status).toBe('completed');
  });

  it('stores raw chunks after cancellation without writing marketplace rows', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    await service.cancel(task.id);

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));

    expect(service.status(task.id)?.status).toBe('cancelled');
    expect(service.getStoredResultCount(task.id)).toBe(1);
    expect(
      new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123'),
    ).toBeUndefined();
  });

  it('stores raw chunks after failure without writing marketplace rows', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    service.handleFailed(`${task.id}::etsy`, 'EXTRACTION_FAILED: captcha');

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));

    expect(service.status(task.id)?.status).toBe('failed');
    expect(service.getStoredResultCount(task.id)).toBe(1);
    expect(
      new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123'),
    ).toBeUndefined();
  });

  it('rolls back pipeline writes on failure and retries the unprocessed chunk', async () => {
    let failOnce = true;
    const flaky = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('flaky'),
      pipeline: async (raw, deps) => {
        if (failOnce) {
          failOnce = false;
          await runDataPipeline(raw, deps);
          throw new Error('pipeline exploded');
        }
        return runDataPipeline(raw, deps);
      },
    });
    const task = await flaky.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const chunk = payload({ taskId: `${task.id}::etsy` });

    await expect(flaky.handleResult(chunk)).rejects.toThrow('pipeline exploded');

    expect(
      new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123'),
    ).toBeUndefined();
    expect(new CollectionChunkRepository(handle.db).isProcessed(`${task.id}::etsy`, 0, 0)).toBe(
      false,
    );

    await flaky.handleResult(chunk);

    expect(new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123')).toBeDefined();
    expect(new CollectionChunkRepository(handle.db).isProcessed(`${task.id}::etsy`, 0, 0)).toBe(
      true,
    );
  });

  it('pauses the extension on ingestion failure and replays the unprocessed chunk', async () => {
    let failOnce = true;
    const sendControl = vi.fn(async () => undefined);
    const transport: CollectionTransport = {
      sendTask: async () => ({ taskId: 'legacy', chunkCount: 0 }),
      sendControl,
    };
    const flaky = new CollectionService({
      database: handle,
      events,
      transport,
      now: () => new Date(NOW),
      createId: createIds('ingest'),
      pipeline: async (raw, deps) => {
        if (failOnce) {
          failOnce = false;
          await runDataPipeline(raw, deps);
          throw new Error('pipeline exploded');
        }
        return runDataPipeline(raw, deps);
      },
    });
    const task = await flaky.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = flaky.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });

    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });
    const progress: string[] = [];
    events.onAny((channel, event) => {
      if (channel === 'research.task.progress') {
        progress.push((event as { message?: string }).message ?? '');
      }
    });

    await expect(flaky.handleResult(chunk)).rejects.toThrow('pipeline exploded');

    const chunks = new CollectionChunkRepository(handle.db);
    const failed = chunks.find(extTask, 0, 0);
    expect(failed?.processedAt).toBeUndefined();
    expect(failed?.attemptCount).toBe(1);
    expect(failed?.lastError).toContain('pipeline exploded');

    await flaky.handleIngestionFailure(extTask, new Error('pipeline exploded'));

    expect(sendControl).toHaveBeenCalledWith({ taskId: extTask, action: 'pause' });
    expect(flaky.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: {
        code: 'INGESTION_FAILED',
        kind: 'ingestion',
        stage: 'ingestion',
        attempt: 1,
      },
    });
    expect(
      flaky.steps(task.id).find((candidate) => candidate.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'retry_scheduled', errorCode: 'INGESTION_FAILED' });

    const taskEvents = new TaskJobEventRepository(handle.db);
    const timeline = taskEvents.listByTask(task.id);
    expect(timeline.map((event) => event.type)).toEqual(
      expect.arrayContaining(['ingestion_failed', 'retry_scheduled']),
    );
    expect(timeline.find((event) => event.type === 'ingestion_failed')).toMatchObject({
      code: 'INGESTION_FAILED',
      stage: 'ingestion',
      level: 'warning',
    });

    await flaky.replayUnprocessedChunks();

    expect(chunks.isProcessed(extTask, 0, 0)).toBe(true);
    expect(new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123')).toBeDefined();
    expect(sendControl).toHaveBeenCalledWith({ taskId: extTask, action: 'resume' });
    expect(flaky.status(task.id)?.status).toBe('running');
    expect(progress.some((message) => message.includes('Collected 1 records'))).toBe(true);
    expect(taskEvents.listByTask(task.id).map((event) => event.type)).toEqual(
      expect.arrayContaining(['page_committed', 'resumed']),
    );
  });

  it('fails the platform step and task after exhausted ingestion replay attempts', async () => {
    const sendControl = vi.fn(async () => undefined);
    const alwaysFailing = new CollectionService({
      database: handle,
      transport: {
        sendTask: async () => ({ taskId: 'legacy', chunkCount: 0 }),
        sendControl,
      },
      now: () => new Date(NOW),
      createId: createIds('exhaust'),
      pipeline: async () => {
        throw new Error('pipeline always fails');
      },
    });
    const task = await alwaysFailing.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = alwaysFailing.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });

    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      await expect(alwaysFailing.handleResult(chunk)).rejects.toThrow('pipeline always fails');
      await alwaysFailing.handleIngestionFailure(extTask, new Error('pipeline always fails'));
      expect(alwaysFailing.status(task.id)).toMatchObject({
        status: 'retry_scheduled',
        lastFailure: { code: 'INGESTION_FAILED', kind: 'ingestion', attempt },
      });
    }

    await expect(alwaysFailing.handleResult(chunk)).rejects.toThrow('pipeline always fails');
    await alwaysFailing.handleIngestionFailure(extTask, new Error('pipeline always fails'));

    expect(alwaysFailing.status(task.id)).toMatchObject({
      status: 'failed',
      lastFailure: { code: 'INGESTION_FAILED', kind: 'ingestion', attempt: 5 },
    });
    expect(
      alwaysFailing
        .steps(task.id)
        .find((candidate) => candidate.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'failed', errorCode: 'INGESTION_FAILED' });
    const timeline = new TaskJobEventRepository(handle.db).listByTask(task.id);
    expect(timeline.filter((event) => event.type === 'ingestion_failed')).toHaveLength(5);
    expect(timeline.at(-1)).toMatchObject({
      type: 'failed',
      code: 'INGESTION_FAILED',
    });
  });

  it('schedules transient failures for automatic retry and requeues when due', async () => {
    let attempts = 0;
    let current = new Date(NOW);
    const sends: CollectionTransportRequest[] = [];
    const transport: CollectionTransport = {
      sendTask: vi.fn(async (request: CollectionTransportRequest) => {
        attempts += 1;
        sends.push(request);
        if (attempts === 1) {
          throw new AppError('EXTRACTION_FAILED', 'navigation timed out', {
            retryable: true,
          });
        }
        return { taskId: 'ext-1', chunkCount: 0 };
      }),
    };
    const resilient = new CollectionService({
      database: handle,
      transport,
      now: () => current,
      createId: createIds('resilient'),
    });
    const task = await resilient.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await resilient.start(task.id);
    await resilient.whenIdle(task.id);

    const scheduled = resilient.status(task.id);
    expect(scheduled).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'EXTRACTION_FAILED', kind: 'transient' },
    });
    expect(scheduled?.nextAttemptAt).toBeDefined();
    expect(
      resilient.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'retry_scheduled' });

    // Not due yet: requeue does nothing.
    expect(await resilient.requeueRetryTasks()).toEqual([]);

    current = new Date(Date.parse(scheduled?.nextAttemptAt ?? NOW) + 1);
    expect(await resilient.requeueRetryTasks()).toEqual([task.id]);
    await resilient.whenIdle(task.id);

    expect(attempts).toBe(2);
    expect(sends[1]).toMatchObject({ mode: 'resume' });
    expect(sends[1]?.rerun).toBeUndefined();
    expect(resilient.status(task.id)?.status).toBe('completed');
  });

  it('waits for in-flight chunk ingestion in whenAllIdle', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('slow'),
      pipeline: async (raw, deps) => {
        await gate;
        return runDataPipeline(raw, deps);
      },
    });

    const ingestion = slow.handleResult(payload({ taskId: 'task-1' }));
    let idle = false;
    const waiting = slow.whenAllIdle().then(() => {
      idle = true;
    });

    await Promise.resolve();
    expect(idle).toBe(false);

    release();
    await ingestion;
    await waiting;
    expect(idle).toBe(true);
  });

  it('schedules interrupted running tasks for retry on recovery', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stalled = new CollectionService({
      database: handle,
      transport: {
        sendTask: async () => {
          await gate;
          return { taskId: 'ext-1', chunkCount: 0 };
        },
      },
      now: () => new Date(NOW),
      createId: createIds('stalled'),
    });
    const task = await stalled.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await stalled.start(task.id);
    expect(stalled.status(task.id)?.status).toBe('running');

    const recovered = stalled.recoverInterruptedTasks();

    expect(recovered).toContain(task.id);
    expect(stalled.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'BROWSER_DISCONNECTED', kind: 'transient' },
    });
    expect(stalled.status(task.id)?.nextAttemptAt).toBeDefined();
    expect(
      stalled.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'pending' });

    release();
    await stalled.whenIdle(task.id);
  });

  it('needs a transport to start collection and leaves the task pending otherwise', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await expect(service.start(task.id)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    expect(service.status(task.id)?.status).toBe('pending');
  });

  it('pauses, resumes and cancels a running task', async () => {
    const transport: CollectionTransport = {
      sendTask: () => new Promise(() => undefined),
    };
    const running = new CollectionService({
      database: handle,
      events,
      transport,
      now: () => new Date(NOW),
      createId: createIds('running'),
    });
    const task = await running.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await running.start(task.id);
    expect(running.status(task.id)?.status).toBe('running');

    expect((await running.pause(task.id)).status).toBe('paused');
    expect((await running.resume(task.id)).status).toBe('running');
    expect((await running.cancel(task.id)).status).toBe('cancelled');
  });

  it('keeps a nested price object from the extension', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    await service.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        records: [
          {
            platform: 'etsy',
            externalId: '123',
            title: 'Wall art',
            url: 'https://www.etsy.com/listing/123',
            price: { amount: 24, currency: 'USD' },
            images: [],
          },
        ],
      }),
    );

    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(listing?.price).toBe(24);
    expect(listing?.currency).toBe('USD');
  });

  it('preserves the page auth state on normalized sources and evidence', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy`, authState: 'authenticated' }));

    const evidence = new EvidenceRepository(handle.db).listBySource('marketplace', 'etsy');
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => entry.metadata.authState === 'authenticated')).toBe(true);
  });

  it('propagates allow-listed rankKind from extension records to observation evidence', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        records: [
          {
            externalId: 'ranked',
            title: 'Ranked listing',
            url: 'https://www.etsy.com/listing/ranked',
            searchPosition: 2,
            searchResultType: 'organic',
            rankKind: 'search_position',
          },
          {
            externalId: 'missing-rank-kind',
            title: 'Missing rank kind',
            url: 'https://www.etsy.com/listing/missing-rank-kind',
            price: { amount: 24, currency: 'USD' },
          },
          {
            externalId: 'unknown-rank-kind',
            title: 'Unknown rank kind',
            url: 'https://www.etsy.com/listing/unknown-rank-kind',
            price: { amount: 24, currency: 'USD' },
            rankKind: 'guessed_rank',
          },
        ],
      }),
    );

    const listings = new ListingRepository(handle.db);
    const observations = new ObservationRepository(handle.db);
    const evidence = new EvidenceRepository(handle.db).listBySource('marketplace', 'etsy');
    const evidenceById = new Map(evidence.map((entry) => [entry.id, entry]));

    const ranked = listings.findByPlatformExternalId('etsy', 'ranked');
    expect(ranked).toBeDefined();
    const rankedObservations = observations.listByListing(ranked!.id);
    expect(rankedObservations.length).toBeGreaterThan(0);
    expect(
      rankedObservations.every(
        (observation) =>
          evidenceById.get(observation.evidenceId ?? '')?.metadata.rankKind === 'search_position',
      ),
    ).toBe(true);

    for (const externalId of ['missing-rank-kind', 'unknown-rank-kind']) {
      const listing = listings.findByPlatformExternalId('etsy', externalId);
      expect(listing).toBeDefined();
      const rows = observations.listByListing(listing!.id);
      expect(rows.length).toBeGreaterThan(0);
      expect(
        rows.every((observation) => {
          const entry = evidenceById.get(observation.evidenceId ?? '');
          return entry !== undefined && !('rankKind' in entry.metadata);
        }),
      ).toBe(true);
    }
  });

  it('routes a reviews result to the reviews table instead of listings', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await service.handleResult(payload({ taskId: `${task.id}::etsy` }));
    await service.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        action: 'reviews',
        pageIndex: 1,
        chunkIndex: 0,
        records: [
          {
            listingId: '123',
            externalId: 'review-1',
            rating: 5,
            content: 'Lovely print',
            createdAt: NOW,
          },
        ],
      }),
    );

    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(listing).toBeDefined();
    if (listing === undefined) {
      return;
    }

    const rows = handle.sqlite
      .prepare(
        'SELECT external_id, rating, content, collected_at FROM reviews WHERE listing_id = ?',
      )
      .all(listing.id) as Array<{
      external_id: string;
      rating: number;
      content: string;
      collected_at: string;
    }>;
    expect(rows).toEqual([
      {
        external_id: 'review-1',
        rating: 5,
        content: 'Lovely print',
        collected_at: NOW,
      },
    ]);

    // The review chunk must not create a second listing from a review record.
    const listings = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM platform_listings')
      .get() as { count: number };
    expect(listings.count).toBe(1);
    expect(new CollectionChunkRepository(handle.db).isProcessed(`${task.id}::etsy`, 1, 0)).toBe(
      true,
    );
  });

  it('notifies background review analysis after a review chunk commits', async () => {
    const onReviewsIngested = vi.fn();
    const reviewService = new CollectionService({
      database: handle,
      events,
      now: () => new Date(NOW),
      createId: createIds('review-task'),
      onReviewsIngested,
    });
    const task = await reviewService.createTask({ goal: 'wall art', platforms: ['etsy'] });
    await reviewService.handleResult(payload({ taskId: `${task.id}::etsy` }));
    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');

    await reviewService.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        action: 'reviews',
        pageIndex: 1,
        chunkIndex: 0,
        records: [
          {
            listingId: '123',
            externalId: 'review-1',
            rating: 5,
            content: 'Lovely print',
            createdAt: NOW,
          },
        ],
      }),
    );

    expect(onReviewsIngested).toHaveBeenCalledTimes(1);
    expect(onReviewsIngested).toHaveBeenCalledWith({
      taskId: task.id,
      platform: 'etsy',
      reviewIds: [expect.any(String)],
      listingIds: [listing?.id],
    });
  });

  it('rejects an incomplete review record instead of dropping it silently', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const extensionTask = `${task.id}::etsy`;

    await service.handleResult(payload({ taskId: extensionTask }));

    await expect(
      service.handleResult(
        payload({
          taskId: extensionTask,
          action: 'reviews',
          pageIndex: 1,
          chunkIndex: 0,
          records: [
            {
              listingId: '123',
              externalId: 'review-1',
              rating: 5,
              createdAt: NOW,
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD', retryable: true });

    expect(new CollectionChunkRepository(handle.db).isProcessed(extensionTask, 1, 0)).toBe(false);
    const row = handle.sqlite.prepare('SELECT COUNT(*) AS count FROM reviews').get() as {
      count: number;
    };
    expect(row.count).toBe(0);
  });

  it('rejects reviews for a terminal task instead of marking them processed', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    await service.cancel(task.id);
    const extensionTask = `${task.id}::etsy`;

    await expect(
      service.handleResult(
        payload({
          taskId: extensionTask,
          action: 'reviews',
          records: [
            {
              listingId: '123',
              externalId: 'review-1',
              rating: 5,
              content: 'Lovely print',
              createdAt: NOW,
            },
          ],
        }),
      ),
    ).rejects.toMatchObject({ code: 'TASK_TERMINAL', retryable: false });

    expect(new CollectionChunkRepository(handle.db).isProcessed(extensionTask, 0, 0)).toBe(false);
  });

  it('persists a seller detail as a seller without requiring or creating a listing', async () => {
    const progress: string[] = [];
    events.on('research.task.progress', (event) => progress.push(event.message ?? ''));
    const task = await service.createTask({ goal: 'shop research', platforms: ['etsy'] });
    const extensionTask = `${task.id}::etsy`;

    await service.handleResult(
      payload({
        taskId: extensionTask,
        action: 'seller_detail',
        pageUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
        records: [
          {
            id: 'etsy-seller-FernAndInkStudio',
            platform: 'etsy',
            externalId: 'FernAndInkStudio',
            name: 'Fern & Ink Studio',
            country: 'United States',
            shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
            listingCount: 128,
            rating: 4.9,
            metadata: { joined: '2019' },
          },
        ],
      }),
    );

    const seller = new SellerRepository(handle.db).findByPlatformExternalId(
      'etsy',
      'FernAndInkStudio',
    );
    expect(seller).toMatchObject({
      name: 'Fern & Ink Studio',
      country: 'United States',
      shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
      metadata: { joined: '2019', listingCount: 128, rating: 4.9 },
    });

    // A seller-only chunk is valid and must not invent a product row.
    const listings = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM platform_listings')
      .get() as { count: number };
    expect(listings.count).toBe(0);

    expect(progress.at(-1)).toBe('Collected 1 seller');
    expect(new CollectionChunkRepository(handle.db).isProcessed(extensionTask, 0, 0)).toBe(true);
  });

  it('persists a rich shop profile through the seller repository', async () => {
    const task = await service.createTask({ goal: 'shop research', platforms: ['etsy'] });
    const extensionTask = `${task.id}::etsy`;
    const profileUpdatedAt = '2026-12-13T04:05:06.000Z';

    await service.handleResult(
      payload({
        taskId: extensionTask,
        action: 'seller_detail',
        pageUrl: 'https://www.etsy.com/shop/BZceramics',
        extractedAt: profileUpdatedAt,
        records: [
          {
            id: 'etsy-seller-BZceramics',
            platform: 'etsy',
            externalId: 'BZceramics',
            name: 'BZceramics',
            country: 'Australia',
            shopUrl: 'https://www.etsy.com/shop/BZceramics',
            logoUrl:
              'https://i.etsystatic.com/18265806/c/1167/1167/56/52/isla/6ed806/85283344/isla_500x500.85283344_fb1s3ri2.jpg',
            bannerUrl:
              'https://i.etsystatic.com/18265806/r/isbl/68a0ff/44465220/isbl_fullxfull.44465220_kcdkapuu.jpg',
            description:
              'Shop All about handmade ceramics by BZceramics located in Gold Coast, Australia.',
            location: 'Gold Coast, Australia',
            salesCount: 6700,
            reviewCount: 1649,
            rating: 4.9,
            followerCount: 4259,
            joinedYear: 2018,
            profileUpdatedAt,
            metadata: { joinedLabel: '8 years on Etsy', ratingSource: 'json-ld' },
          },
        ],
      }),
    );

    const seller = new SellerRepository(handle.db).findByPlatformExternalId('etsy', 'BZceramics');
    expect(seller).toMatchObject({
      id: 'etsy-seller-BZceramics',
      name: 'BZceramics',
      country: 'Australia',
      shopUrl: 'https://www.etsy.com/shop/BZceramics',
      logoUrl:
        'https://i.etsystatic.com/18265806/c/1167/1167/56/52/isla/6ed806/85283344/isla_500x500.85283344_fb1s3ri2.jpg',
      bannerUrl:
        'https://i.etsystatic.com/18265806/r/isbl/68a0ff/44465220/isbl_fullxfull.44465220_kcdkapuu.jpg',
      description:
        'Shop All about handmade ceramics by BZceramics located in Gold Coast, Australia.',
      location: 'Gold Coast, Australia',
      salesCount: 6700,
      reviewCount: 1649,
      rating: 4.9,
      followerCount: 4259,
      joinedYear: 2018,
      profileUpdatedAt,
      metadata: {
        joinedLabel: '8 years on Etsy',
        ratingSource: 'json-ld',
        rating: 4.9,
      },
    });

    const listings = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM platform_listings')
      .get() as { count: number };
    expect(listings.count).toBe(0);
  });

  it('skips a malformed seller record with a warning instead of ingesting a listing', async () => {
    const progress: string[] = [];
    events.on('research.task.progress', (event) => progress.push(event.message ?? ''));
    const task = await service.createTask({ goal: 'shop research', platforms: ['etsy'] });
    const extensionTask = `${task.id}::etsy`;

    await service.handleResult(
      payload({
        taskId: extensionTask,
        action: 'seller_detail',
        pageUrl: 'https://www.etsy.com/shop/BrokenShop',
        records: [
          {
            id: 'etsy-seller-BrokenShop',
            platform: 'etsy',
            externalId: 'BrokenShop',
            name: 'Broken Shop',
            shopUrl: 'https://www.etsy.com/shop/BrokenShop',
            listingCount: -1,
            rating: 9.9,
            metadata: {},
          },
        ],
      }),
    );

    expect(
      new SellerRepository(handle.db).findByPlatformExternalId('etsy', 'BrokenShop'),
    ).toBeUndefined();
    const listings = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM platform_listings')
      .get() as { count: number };
    expect(listings.count).toBe(0);

    const message = progress.at(-1) ?? '';
    expect(message).toContain('Collected 0 sellers');
    expect(message).toContain('seller record 0 skipped');
    expect(message).toContain('1 warning');
    expect(new CollectionChunkRepository(handle.db).isProcessed(extensionTask, 0, 0)).toBe(true);
  });

  it('merges seller metadata across successive seller detail chunks', async () => {
    const task = await service.createTask({ goal: 'shop research', platforms: ['etsy'] });
    const extensionTask = `${task.id}::etsy`;

    await service.handleResult(
      payload({
        taskId: extensionTask,
        action: 'seller_detail',
        pageIndex: 0,
        pageUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
        records: [
          {
            id: 'etsy-seller-FernAndInkStudio',
            platform: 'etsy',
            externalId: 'FernAndInkStudio',
            name: 'Fern & Ink Studio',
            country: 'United States',
            shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
            listingCount: 128,
            rating: 4.9,
            metadata: { joined: '2019' },
          },
        ],
      }),
    );

    // A later observation carries only the counters it measured; the earlier
    // identity and metadata keys must survive the merge.
    await service.handleResult(
      payload({
        taskId: extensionTask,
        action: 'seller_detail',
        pageIndex: 1,
        pageUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
        records: [
          {
            platform: 'etsy',
            externalId: 'FernAndInkStudio',
            listingCount: 130,
            rating: 4.8,
            metadata: {},
          },
        ],
      }),
    );

    const seller = new SellerRepository(handle.db).findByPlatformExternalId(
      'etsy',
      'FernAndInkStudio',
    );
    expect(seller).toMatchObject({
      name: 'Fern & Ink Studio',
      country: 'United States',
      shopUrl: 'https://www.etsy.com/shop/FernAndInkStudio',
      metadata: { joined: '2019', listingCount: 130, rating: 4.8 },
    });
  });

  it('mints an id for an id-less seller and skips an unidentifiable record', async () => {
    const progress: string[] = [];
    events.on('research.task.progress', (event) => progress.push(event.message ?? ''));
    const task = await service.createTask({ goal: 'shop research', platforms: ['etsy'] });
    const extensionTask = `${task.id}::etsy`;

    await service.handleResult(
      payload({
        taskId: extensionTask,
        action: 'seller_detail',
        pageUrl: 'https://www.etsy.com/shop/NoIdShop',
        records: [
          {
            platform: 'etsy',
            externalId: 'NoIdShop',
            name: 'No Id Shop',
            country: 'Canada',
            metadata: {},
          },
          { platform: 'etsy', name: 'Anonymous', listingCount: 3, metadata: {} },
        ],
      }),
    );

    const sellers = new SellerRepository(handle.db);
    expect(sellers.findByPlatformExternalId('etsy', 'NoIdShop')).toMatchObject({
      id: 'etsy-seller-NoIdShop',
      name: 'No Id Shop',
      country: 'Canada',
    });
    expect(sellers.list()).toHaveLength(1);

    // Neither seller record may leak into the listing table.
    const listings = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM platform_listings')
      .get() as { count: number };
    expect(listings.count).toBe(0);

    const message = progress.at(-1) ?? '';
    expect(message).toContain('Collected 1 seller');
    expect(message).toContain('seller record 1 skipped');
    expect(message).toContain('externalId');
  });

  it('upper-cases a lowercase nested price currency from the extension', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    await service.handleResult(
      payload({
        taskId: `${task.id}::etsy`,
        records: [
          {
            platform: 'etsy',
            externalId: '123',
            title: 'Wall art',
            url: 'https://www.etsy.com/listing/123',
            price: { amount: 24, currency: 'usd' },
            images: [],
          },
        ],
      }),
    );

    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(listing?.price).toBe(24);
    expect(listing?.currency).toBe('USD');
  });

  describe('ingestQuickCollect', () => {
    it('ingests a quick add into a completed research task', async () => {
      const outcome = await service.ingestQuickCollect(quickPayload());

      expect(outcome).toEqual({ status: 'accepted', taskId: QUICK_ID });
      const task = service.getTask(outcome.status === 'rejected' ? '' : outcome.taskId);
      expect(task?.status).toBe('completed');
      expect(service.steps(QUICK_ID).map((step) => step.status)).toEqual([
        'completed',
        'completed',
        'completed',
      ]);
      const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
      expect(listing?.price).toBe(24);
    });

    it('is idempotent for a replayed quick add', async () => {
      const first = await service.ingestQuickCollect(quickPayload());
      const second = await service.ingestQuickCollect(quickPayload());

      expect(first.status).toBe('accepted');
      expect(second.status).toBe('already_completed');
      const rows = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
      expect(rows).toBeDefined();
      expect(service.getStoredResultCount(first.taskId)).toBe(1);
    });

    it('rejects a quick add whose task already failed', async () => {
      const store = new SqliteResearchTaskStore(handle.db);
      store.createTaskWithSteps(
        {
          id: QUICK_ID,
          name: 'Quick collect',
          status: 'failed',
          input: { goal: 'Quick collect', platforms: ['etsy'] },
          platforms: ['etsy'],
        },
        [],
      );

      await expect(service.ingestQuickCollect(quickPayload())).resolves.toMatchObject({
        status: 'rejected',
        taskId: QUICK_ID,
      });
    });

    it('promotes a paused task before ingesting', async () => {
      const payloadValue = quickPayload();
      const store = new SqliteResearchTaskStore(handle.db);
      store.createTaskWithSteps(
        {
          id: payloadValue.quickId,
          name: 'Quick collect',
          status: 'paused',
          input: { goal: 'Quick collect', platforms: ['etsy'] },
          platforms: ['etsy'],
        },
        [],
      );

      const outcome = await service.ingestQuickCollect(payloadValue);
      expect(outcome.status).toBe('accepted');
      expect(service.getTask(payloadValue.quickId)?.status).toBe('completed');
    });

    it('completes two concurrent deliveries without deadlocking', async () => {
      const [first, second] = await Promise.all([
        service.ingestQuickCollect(quickPayload()),
        service.ingestQuickCollect(quickPayload()),
      ]);

      expect([first.status, second.status].sort()).toEqual(['accepted', 'already_completed']);
      expect(service.getStoredResultCount(QUICK_ID)).toBe(1);
    });

    it('rejects an inconsistent quick add without creating task rows', async () => {
      const payloadValue = quickPayload({ url: 'https://www.etsy.com/listing/999' });

      const outcome = await service.ingestQuickCollect(payloadValue);

      expect(outcome.status).toBe('rejected');
      expect(service.getTask(QUICK_ID)).toBeUndefined();
      const rows = handle.sqlite.prepare('SELECT COUNT(*) AS count FROM task_jobs').get() as {
        count: number;
      };
      expect(rows.count).toBe(0);
    });
  });

  describe('scheduleQuickAdd', () => {
    function createTransport() {
      const dispatched: CollectionTransportRequest[] = [];
      const dispatchTask = vi.fn(async (request: CollectionTransportRequest) => {
        dispatched.push(request);
        return {
          taskId: request.taskId ?? 'ext',
          attemptId: request.attemptId ?? 'attempt-1',
          acceptedAt: NOW,
        };
      });
      const sendTask = vi.fn(async () => ({ taskId: 'legacy', chunkCount: 0 }));
      const scheduled = new CollectionService({
        database: handle,
        transport: { sendTask, dispatchTask },
        now: () => new Date(NOW),
        createId: createIds('quick-schedule'),
      });
      return { scheduled, dispatched, dispatchTask, sendTask };
    }

    it('stores a research task_jobs row with the link payload and dispatches listing_detail', async () => {
      const { scheduled, dispatched, dispatchTask } = createTransport();
      const request = quickCaptureRequest();

      const outcome = await scheduled.scheduleQuickAdd(request);
      await scheduled.whenIdle(QUICK_ID);

      expect(outcome).toEqual({ status: 'accepted', taskId: QUICK_ID });
      const row = handle.sqlite
        .prepare('SELECT kind, name, payload_json FROM task_jobs WHERE id = ?')
        .get(QUICK_ID) as { kind: string; name: string; payload_json: string } | undefined;
      expect(row).toBeDefined();
      expect(row?.kind).toBe('research.collection');
      expect(row?.name).toBe('Wall art');
      expect(JSON.parse(row?.payload_json ?? '{}')).toEqual({
        input: {
          goal: 'Wall art',
          platforms: ['etsy'],
          mode: 'link',
          url: 'https://www.etsy.com/listing/123',
        },
        platforms: ['etsy'],
      });
      expect(scheduled.steps(QUICK_ID).map((step) => step.name)).toEqual([
        'collect_marketplace:etsy',
        'normalize',
        'persist',
      ]);
      expect(dispatchTask).toHaveBeenCalledTimes(1);
      expect(dispatched[0]).toMatchObject({
        platform: 'etsy',
        action: 'listing_detail',
        url: 'https://www.etsy.com/listing/123',
      });
      expect(dispatched[0]?.query).toBeUndefined();
    });

    it('is idempotent for replayed requests while the task is still running', async () => {
      const { scheduled, dispatchTask } = createTransport();
      const request = quickCaptureRequest();

      const first = await scheduled.scheduleQuickAdd(request);
      await scheduled.whenIdle(QUICK_ID);
      const second = await scheduled.scheduleQuickAdd(request);
      await scheduled.whenIdle(QUICK_ID);

      expect(first).toEqual({ status: 'accepted', taskId: QUICK_ID });
      expect(second).toEqual({ status: 'accepted', taskId: QUICK_ID });
      expect(dispatchTask).toHaveBeenCalledTimes(1);
      const count = handle.sqlite
        .prepare('SELECT COUNT(*) AS count FROM task_jobs WHERE id = ?')
        .get(QUICK_ID) as { count: number };
      expect(count.count).toBe(1);
    });

    it('returns already_completed when the quick task already succeeded', async () => {
      const store = new SqliteResearchTaskStore(handle.db);
      store.createTaskWithSteps(
        {
          id: QUICK_ID,
          name: 'Wall art',
          status: 'completed',
          input: {
            goal: 'Wall art',
            platforms: ['etsy'],
            mode: 'link',
            url: 'https://www.etsy.com/listing/123',
          },
          platforms: ['etsy'],
        },
        [],
      );
      const { scheduled, dispatchTask } = createTransport();

      await expect(scheduled.scheduleQuickAdd(quickCaptureRequest())).resolves.toEqual({
        status: 'already_completed',
        taskId: QUICK_ID,
      });
      expect(dispatchTask).not.toHaveBeenCalled();
    });

    it.each(['failed', 'cancelled'] as const)(
      'rejects when the quick task already ended as %s',
      async (status) => {
        const store = new SqliteResearchTaskStore(handle.db);
        store.createTaskWithSteps(
          {
            id: QUICK_ID,
            name: 'Wall art',
            status,
            input: {
              goal: 'Wall art',
              platforms: ['etsy'],
              mode: 'link',
              url: 'https://www.etsy.com/listing/123',
            },
            platforms: ['etsy'],
          },
          [
            {
              id: 'failed-step',
              taskId: QUICK_ID,
              name: 'collect_marketplace:etsy',
              error: 'listing unavailable',
            },
          ],
        );
        const { scheduled } = createTransport();

        await expect(scheduled.scheduleQuickAdd(quickCaptureRequest())).resolves.toEqual({
          status: 'rejected',
          taskId: QUICK_ID,
          message: 'listing unavailable',
        });
      },
    );

    it('requires a collection transport without creating a task', async () => {
      await expect(service.scheduleQuickAdd(quickCaptureRequest())).rejects.toMatchObject({
        code: 'NOT_IMPLEMENTED',
      });
      expect(service.getTask(QUICK_ID)).toBeUndefined();
    });
  });

  it('resumes a paused task whose platform step was blocked and clears attention on retry', async () => {
    let temuAttempts = 0;
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      if (request.platform === 'temu') {
        temuAttempts += 1;
        if (temuAttempts === 1) {
          throw new AppError('CAPTCHA', 'Solve the captcha');
        }
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const controlled = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('pause-blocked'),
    });
    const task = await controlled.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });

    await controlled.start(task.id);
    await controlled.whenIdle(task.id);
    expect(controlled.status(task.id)?.status).toBe('blocked');
    expect(
      controlled.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed' });

    await controlled.pause(task.id);
    expect(controlled.status(task.id)?.status).toBe('paused');

    const resumed = await controlled.resume(task.id);
    expect(resumed.status).toBe('running');
    await controlled.whenIdle(task.id);

    expect(sends).toHaveLength(3);
    expect(sends.at(-1)).toMatchObject({
      platform: 'temu',
      mode: 'resume',
      clearAttention: true,
    });
    expect(sends.at(-1)?.rerun).toBeUndefined();
    expect(controlled.status(task.id)?.status).toBe('completed');
    const temu = controlled.steps(task.id).find((step) => step.name === 'collect_marketplace:temu');
    expect(temu).toMatchObject({ status: 'completed' });
    expect(temu?.error).toBeUndefined();
    expect(temu?.errorCode).toBeUndefined();
    expect(temu?.failure).toBeUndefined();
  });

  it('resumes a paused task whose platform step was waiting for retry', async () => {
    let attempts = 0;
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      attempts += 1;
      if (attempts === 1) {
        throw new AppError('RATE_LIMITED', 'Slow down', {
          context: { retryAfterMs: 60_000 },
        });
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const controlled = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('pause-retry'),
    });
    const task = await controlled.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await controlled.start(task.id);
    await controlled.whenIdle(task.id);
    expect(controlled.status(task.id)?.status).toBe('retry_scheduled');

    await controlled.pause(task.id);
    expect(controlled.status(task.id)?.status).toBe('paused');

    const resumed = await controlled.resume(task.id);
    expect(resumed.status).toBe('running');
    await controlled.whenIdle(task.id);

    expect(sends).toHaveLength(2);
    expect(sends[1]).toMatchObject({ platform: 'etsy', mode: 'resume' });
    expect(sends[1]?.rerun).toBeUndefined();
    expect(controlled.status(task.id)?.status).toBe('completed');
    const step = controlled
      .steps(task.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(step).toMatchObject({ status: 'completed' });
    expect(step?.error).toBeUndefined();
    expect(step?.errorCode).toBeUndefined();
    expect(step?.failure).toBeUndefined();
  });

  it('start resets a parked blocked or retry_scheduled task before dispatching', async () => {
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const parked = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('start-parked'),
    });
    const blocked = await parked.createTask({ goal: 'wall art', platforms: ['etsy'] });
    parked.handleFailure(`${blocked.id}::etsy`, {
      code: 'CAPTCHA',
      kind: 'needs_user',
      message: 'Solve the captcha',
      stage: 'collect',
      retryable: false,
      attempt: 1,
      platform: 'etsy',
    });
    expect(parked.status(blocked.id)?.status).toBe('blocked');

    await parked.start(blocked.id);
    await parked.whenIdle(blocked.id);
    expect(sends).toHaveLength(1);
    expect(sends[0]).toMatchObject({
      platform: 'etsy',
      mode: 'resume',
      clearAttention: true,
    });
    expect(parked.status(blocked.id)?.status).toBe('completed');

    const scheduled = await parked.createTask({ goal: 'wall art', platforms: ['etsy'] });
    parked.handleFailure(`${scheduled.id}::etsy`, {
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      message: 'Slow down',
      stage: 'collect',
      retryable: true,
      retryAfterMs: 60_000,
      attempt: 1,
      platform: 'etsy',
    });
    expect(parked.status(scheduled.id)?.status).toBe('retry_scheduled');

    await parked.start(scheduled.id);
    await parked.whenIdle(scheduled.id);
    expect(sends).toHaveLength(2);
    expect(sends[1]).toMatchObject({ platform: 'etsy', mode: 'resume' });
    expect(parked.status(scheduled.id)?.status).toBe('completed');
    expect(parked.status(scheduled.id)?.lastFailure).toBeUndefined();
  });

  it('handles late completion after a task moved to retry_scheduled or blocked', async () => {
    const retryTask = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    service.handleFailure(`${retryTask.id}::etsy`, {
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      message: 'Slow down',
      stage: 'collect',
      retryable: true,
      retryAfterMs: 60_000,
      attempt: 1,
      platform: 'etsy',
    });
    expect(service.status(retryTask.id)?.status).toBe('retry_scheduled');
    const retryStep = service
      .steps(retryTask.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(retryStep?.status).toBe('retry_scheduled');
    new SqliteResearchTaskStore(handle.db).updateStep(retryStep!.id, { output: { stale: true } });

    expect(() => service.handleCompleted(`${retryTask.id}::etsy`)).not.toThrow();
    expect(service.status(retryTask.id)?.status).toBe('completed');
    const completedRetryStep = service
      .steps(retryTask.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(completedRetryStep).toMatchObject({ status: 'completed' });
    expect(completedRetryStep?.error).toBeUndefined();
    expect(completedRetryStep?.errorCode).toBeUndefined();
    expect(completedRetryStep?.failure).toBeUndefined();
    expect(completedRetryStep?.output).toBeUndefined();

    const blockedTask = await service.createTask({
      goal: 'wall art',
      platforms: ['etsy', 'temu'],
    });
    service.handleFailure(`${blockedTask.id}::etsy`, {
      code: 'CAPTCHA',
      kind: 'needs_user',
      message: 'Solve the captcha',
      stage: 'collect',
      retryable: false,
      attempt: 1,
      platform: 'etsy',
    });
    service.handleFailure(`${blockedTask.id}::temu`, {
      code: 'INVALID_INPUT',
      kind: 'invalid_input',
      message: 'Unsupported page',
      stage: 'collect',
      retryable: false,
      attempt: 1,
      platform: 'temu',
    });
    expect(service.status(blockedTask.id)?.status).toBe('blocked');

    expect(() => service.handleCompleted(`${blockedTask.id}::etsy`)).not.toThrow();
    expect(service.status(blockedTask.id)?.status).toBe('partial');
  });

  it('re-dispatches a due retry that arrives while an older dispatch loop is in flight', async () => {
    let releaseEtsy: () => void = () => undefined;
    const etsyGate = new Promise<void>((resolve) => {
      releaseEtsy = resolve;
    });
    let current = new Date(NOW);
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      if (request.platform === 'etsy') {
        await etsyGate;
      }
      if (
        request.platform === 'temu' &&
        sends.filter((entry) => entry.platform === 'temu').length === 1
      ) {
        throw new AppError('RATE_LIMITED', 'Slow down', {
          context: { retryAfterMs: 60_000 },
        });
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const overlapping = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => current,
      createId: createIds('overlap'),
    });
    const task = await overlapping.createTask({
      goal: 'wall art',
      platforms: ['etsy', 'temu'],
    });

    await overlapping.start(task.id);
    await vi.waitFor(() => {
      expect(
        overlapping.steps(task.id).find((step) => step.name === 'collect_marketplace:temu')?.status,
      ).toBe('retry_scheduled');
    });

    const scheduled = overlapping.status(task.id);
    expect(scheduled?.status).toBe('running');
    current = new Date(Date.parse(scheduled?.nextAttemptAt ?? NOW) + 1);
    expect(await overlapping.requeueRetryTasks()).toEqual([task.id]);

    releaseEtsy();
    await overlapping.whenIdle(task.id);

    expect(sends.filter((request) => request.platform === 'temu')).toHaveLength(2);
    expect(overlapping.status(task.id)?.status).toBe('completed');
  });

  it('re-arms timers for future retry_scheduled tasks during a requeue scan', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    try {
      const sendTask = vi.fn(async (request: CollectionTransportRequest) => ({
        taskId: request.taskId ?? 'ext',
        chunkCount: 0,
      }));
      const store = new SqliteResearchTaskStore(handle.db);
      const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
      store.updateTask(task.id, { status: 'running' });
      const step = service
        .steps(task.id)
        .find((candidate) => candidate.name === 'collect_marketplace:etsy')!;
      store.updateStep(step.id, { status: 'running' });
      const failure = {
        code: 'RATE_LIMITED',
        kind: 'rate_limited' as const,
        message: 'Slow down',
        stage: 'collect',
        retryable: true,
        attempt: 1,
        platform: 'etsy',
      };
      store.updateStep(step.id, {
        status: 'retry_scheduled',
        error: 'Slow down',
        errorCode: 'RATE_LIMITED',
        failure,
      });
      store.updateTask(task.id, {
        status: 'retry_scheduled',
        nextAttemptAt: new Date(Date.parse(NOW) + 5_000).toISOString(),
        lastFailure: failure,
        attemptCount: 1,
        lastStage: 'collect',
      });
      const restarted = new CollectionService({
        database: handle,
        transport: { sendTask },
        now: () => new Date(),
        createId: createIds('restarted'),
      });

      expect(await restarted.requeueRetryTasks()).toEqual([]);
      expect(sendTask).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(5_001);
      await restarted.whenIdle(task.id);

      expect(sendTask).toHaveBeenCalledTimes(1);
      expect(restarted.status(task.id)?.status).toBe('completed');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores duplicate task.failed events without incrementing attempts or exhausting retries', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'Slow down',
      stage: 'collect',
      retryable: true,
      retryAfterMs: 60_000,
      attempt: 1,
      platform: 'etsy',
    };
    service.handleFailure(`${task.id}::etsy`, failure);
    const first = service.status(task.id);
    expect(first).toMatchObject({ status: 'retry_scheduled', attemptCount: 1 });
    const scheduledAt = first?.nextAttemptAt;

    for (let index = 0; index < 8; index += 1) {
      service.handleFailure(`${task.id}::etsy`, failure);
    }

    const after = service.status(task.id);
    expect(after).toMatchObject({
      status: 'retry_scheduled',
      attemptCount: 1,
      nextAttemptAt: scheduledAt,
    });
    expect(after?.lastFailure?.attempt).toBe(1);
    const step = service
      .steps(task.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(step).toMatchObject({
      status: 'retry_scheduled',
      errorCode: 'RATE_LIMITED',
      retryCount: 0,
    });
    expect(step?.failure?.attempt).toBe(1);

    const blocked = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const captcha = {
      code: 'CAPTCHA',
      kind: 'needs_user' as const,
      message: 'Solve the captcha',
      stage: 'collect',
      retryable: false,
      attempt: 1,
      platform: 'etsy',
    };
    service.handleFailure(`${blocked.id}::etsy`, captcha);
    service.handleFailure(`${blocked.id}::etsy`, captcha);
    expect(service.status(blocked.id)).toMatchObject({
      status: 'blocked',
      attemptCount: 1,
    });
  });

  it('clears stale step failure fields when retrying a scheduled step', async () => {
    let current = new Date(NOW);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      await gate;
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => current,
      createId: createIds('clear-fields'),
    });
    const task = await retrying.createTask({ goal: 'wall art', platforms: ['etsy'] });
    retrying.handleFailure(`${task.id}::etsy`, {
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      message: 'Slow down',
      stage: 'collect',
      retryable: true,
      retryAfterMs: 60_000,
      attempt: 1,
      platform: 'etsy',
    });
    const scheduledStep = retrying
      .steps(task.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy')!;
    new SqliteResearchTaskStore(handle.db).updateStep(scheduledStep.id, {
      output: { stale: true },
    });

    const due = retrying.status(task.id)?.nextAttemptAt;
    current = new Date(Date.parse(due ?? NOW) + 1);
    expect(await retrying.requeueRetryTasks()).toEqual([task.id]);

    const resetStep = retrying
      .steps(task.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(resetStep?.status === 'running' || resetStep?.status === 'pending').toBe(true);
    expect(resetStep?.error).toBeUndefined();
    expect(resetStep?.errorCode).toBeUndefined();
    expect(resetStep?.failure).toBeUndefined();
    expect(resetStep?.output).toBeUndefined();

    release();
    await retrying.whenIdle(task.id);
    expect(retrying.status(task.id)?.status).toBe('completed');
  });

  it('defers late completion while a final chunk ingestion failure is pending and settles after replay', async () => {
    let failOnce = true;
    const sendControl = vi.fn(async () => undefined);
    const sendTask = vi.fn(async () => ({ taskId: 'legacy', chunkCount: 0 }));
    const flaky = new CollectionService({
      database: handle,
      events,
      transport: { sendTask, sendControl },
      now: () => new Date(NOW),
      createId: createIds('late-complete'),
      pipeline: async (raw, deps) => {
        if (failOnce) {
          failOnce = false;
          throw new Error('pipeline exploded');
        }
        return runDataPipeline(raw, deps);
      },
    });
    const task = await flaky.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = flaky.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });

    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });
    const chunks = new CollectionChunkRepository(handle.db);

    await expect(flaky.handleResult(chunk)).rejects.toThrow('pipeline exploded');
    await flaky.handleIngestionFailure(extTask, new Error('pipeline exploded'));
    expect(flaky.status(task.id)?.status).toBe('retry_scheduled');

    // The final task.completed arrives before the chunk was replayed. It must
    // not promote a retry_scheduled ingestion failure into completed.
    flaky.handleCompleted(extTask);
    expect(flaky.status(task.id)?.status).toBe('retry_scheduled');
    expect(chunks.isProcessed(extTask, 0, 0)).toBe(false);

    await flaky.replayUnprocessedChunks();

    expect(chunks.isProcessed(extTask, 0, 0)).toBe(true);
    expect(new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123')).toBeDefined();
    expect(flaky.status(task.id)?.status).toBe('completed');
    const settledStep = flaky
      .steps(task.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(settledStep).toMatchObject({ status: 'completed' });
    expect(settledStep?.error).toBeUndefined();
    expect(settledStep?.errorCode).toBeUndefined();
    expect(settledStep?.failure).toBeUndefined();
    expect(sendControl).toHaveBeenCalledWith({ taskId: extTask, action: 'pause' });
    // The extension task already completed; resuming it would be a no-op.
    expect(sendControl).not.toHaveBeenCalledWith({ taskId: extTask, action: 'resume' });
    expect(sendTask).not.toHaveBeenCalled();
  });

  it('fails rather than completes when deferred completion arrives and replay exhausts attempts', async () => {
    const sendControl = vi.fn(async () => undefined);
    const alwaysFailing = new CollectionService({
      database: handle,
      transport: {
        sendTask: async () => ({ taskId: 'legacy', chunkCount: 0 }),
        sendControl,
      },
      now: () => new Date(NOW),
      createId: createIds('deferred-exhaust'),
      pipeline: async () => {
        throw new Error('pipeline always fails');
      },
    });
    const task = await alwaysFailing.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = alwaysFailing.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });
    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });

    for (let attempt = 1; attempt <= 5; attempt += 1) {
      await expect(alwaysFailing.handleResult(chunk)).rejects.toThrow('pipeline always fails');
      await alwaysFailing.handleIngestionFailure(extTask, new Error('pipeline always fails'));
      if (attempt === 1) {
        alwaysFailing.handleCompleted(extTask);
        expect(alwaysFailing.status(task.id)?.status).toBe('retry_scheduled');
      }
    }

    expect(alwaysFailing.status(task.id)).toMatchObject({
      status: 'failed',
      lastFailure: { code: 'INGESTION_FAILED', kind: 'ingestion', attempt: 5 },
    });
    expect(
      alwaysFailing
        .steps(task.id)
        .find((candidate) => candidate.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'failed', errorCode: 'INGESTION_FAILED' });
    // A late completion after exhaustion must not revive the failed task.
    alwaysFailing.handleCompleted(extTask);
    expect(alwaysFailing.status(task.id)?.status).toBe('failed');
  });

  it('parks a disconnected dispatch in waiting_for_browser without burning attempts and resumes on reconnect', async () => {
    let attempts = 0;
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      attempts += 1;
      sends.push(request);
      if (attempts <= 2) {
        throw new AppError('BROWSER_DISCONNECTED', 'extension is not connected', {
          retryable: true,
        });
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const disconnected = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('waiting-dispatch'),
    });
    const task = await disconnected.createTask({ goal: 'wall art', platforms: ['etsy'] });

    await disconnected.start(task.id);
    await disconnected.whenIdle(task.id);

    expect(disconnected.status(task.id)).toMatchObject({
      status: 'waiting_for_browser',
      lastFailure: { code: 'BROWSER_DISCONNECTED', kind: 'transient', attempt: 1 },
    });
    expect(
      disconnected.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({
      status: 'waiting_for_browser',
      errorCode: 'BROWSER_DISCONNECTED',
    });

    // Repeated dispatches before the extension connects keep the task parked
    // and never increment attempts toward a permanent failure.
    await disconnected.start(task.id);
    await disconnected.whenIdle(task.id);
    expect(disconnected.status(task.id)?.status).toBe('waiting_for_browser');
    expect(disconnected.status(task.id)?.attemptCount ?? 0).toBe(0);
    expect(
      disconnected.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy')?.failure
        ?.attempt,
    ).toBe(1);

    const resumed = await disconnected.retryWaitingTasks();
    expect(resumed).toContain(task.id);
    await disconnected.whenIdle(task.id);

    expect(attempts).toBe(3);
    expect(sends.at(-1)).toMatchObject({ platform: 'etsy', mode: 'resume' });
    expect(disconnected.status(task.id)?.status).toBe('completed');
  });

  it('requeueRetryTasks replays ingestion failures instead of redispatching collect.task', async () => {
    let current = new Date(NOW);
    let pipelineCalls = 0;
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => ({
      taskId: request.taskId ?? 'ext',
      chunkCount: 0,
    }));
    const sendControl = vi.fn(async () => undefined);
    const failing = new CollectionService({
      database: handle,
      transport: { sendTask, sendControl },
      now: () => current,
      createId: createIds('requeue-ingestion'),
      pipeline: async () => {
        pipelineCalls += 1;
        throw new Error('pipeline still broken');
      },
    });
    const task = await failing.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = failing.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });
    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });

    await expect(failing.handleResult(chunk)).rejects.toThrow('pipeline still broken');
    await failing.handleIngestionFailure(extTask, new Error('pipeline still broken'));
    const due = failing.status(task.id)?.nextAttemptAt;
    expect(due).toBeDefined();

    expect(await failing.requeueRetryTasks()).toEqual([]);
    expect(failing.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'INGESTION_FAILED', attempt: 1 },
    });

    current = new Date(Date.parse(due ?? NOW) + 1);
    expect(await failing.requeueRetryTasks()).toEqual([]);
    expect(sendTask).not.toHaveBeenCalled();
    expect(pipelineCalls).toBe(2);
    const chunkAfter = new CollectionChunkRepository(handle.db).find(extTask, 0, 0);
    expect(chunkAfter?.processedAt).toBeUndefined();
    expect(chunkAfter?.attemptCount).toBe(2);
    expect(failing.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'INGESTION_FAILED', kind: 'ingestion', attempt: 2 },
    });
    const stepAfter = failing
      .steps(task.id)
      .find((candidate) => candidate.name === 'collect_marketplace:etsy');
    expect(stepAfter).toMatchObject({
      status: 'retry_scheduled',
      errorCode: 'INGESTION_FAILED',
    });
    expect(stepAfter?.failure?.code).toBe('INGESTION_FAILED');
    expect(sendControl).not.toHaveBeenCalledWith({ taskId: extTask, action: 'resume' });
    await failing.cancel(task.id);
  });

  it('clears ingestion timers on pause and replays without dispatching collect.task on resume', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));
    try {
      let pipelineCalls = 0;
      const sendTask = vi.fn(async (request: CollectionTransportRequest) => ({
        taskId: request.taskId ?? 'ext',
        chunkCount: 0,
      }));
      const sendControl = vi.fn(async () => undefined);
      const flaky = new CollectionService({
        database: handle,
        transport: { sendTask, sendControl },
        now: () => new Date(NOW),
        createId: createIds('pause-ingestion'),
        pipeline: async (raw, deps) => {
          pipelineCalls += 1;
          if (pipelineCalls === 1) {
            throw new Error('pipeline exploded');
          }
          return runDataPipeline(raw, deps);
        },
      });
      const task = await flaky.createTask({ goal: 'wall art', platforms: ['etsy'] });
      const store = new SqliteResearchTaskStore(handle.db);
      store.updateTask(task.id, { status: 'running', startedAt: NOW });
      const step = flaky.steps(task.id)[0]!;
      store.updateStep(step.id, { status: 'running', startedAt: NOW });
      const extTask = `${task.id}::etsy`;
      const chunk = payload({ taskId: extTask });
      const chunks = new CollectionChunkRepository(handle.db);

      await expect(flaky.handleResult(chunk)).rejects.toThrow('pipeline exploded');
      await flaky.handleIngestionFailure(extTask, new Error('pipeline exploded'));
      expect(pipelineCalls).toBe(1);

      await flaky.pause(task.id);
      expect(flaky.status(task.id)?.status).toBe('paused');
      expect(
        flaky.steps(task.id).find((candidate) => candidate.name === 'collect_marketplace:etsy'),
      ).toMatchObject({ status: 'retry_scheduled', errorCode: 'INGESTION_FAILED' });

      await vi.advanceTimersByTimeAsync(60_000);
      expect(pipelineCalls).toBe(1);
      expect(chunks.isProcessed(extTask, 0, 0)).toBe(false);

      const resumed = await flaky.resume(task.id);
      expect(resumed.status).toBe('running');
      expect(chunks.isProcessed(extTask, 0, 0)).toBe(true);
      expect(pipelineCalls).toBe(2);
      expect(sendTask).not.toHaveBeenCalled();
      expect(sendControl).toHaveBeenCalledWith({ taskId: extTask, action: 'resume' });
      const recoveredStep = flaky
        .steps(task.id)
        .find((candidate) => candidate.name === 'collect_marketplace:etsy');
      expect(recoveredStep).toMatchObject({ status: 'running' });
      expect(recoveredStep?.error).toBeUndefined();
      expect(recoveredStep?.failure).toBeUndefined();
      expect(flaky.status(task.id)?.lastFailure).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('start keeps an ingestion failure pending instead of redispatching or clearing diagnostics', async () => {
    let pipelineCalls = 0;
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => ({
      taskId: request.taskId ?? 'ext',
      chunkCount: 0,
    }));
    const sendControl = vi.fn(async () => undefined);
    const failing = new CollectionService({
      database: handle,
      transport: { sendTask, sendControl },
      now: () => new Date(NOW),
      createId: createIds('start-ingestion'),
      pipeline: async () => {
        pipelineCalls += 1;
        throw new Error('pipeline still broken');
      },
    });
    const task = await failing.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = failing.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });
    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });

    await expect(failing.handleResult(chunk)).rejects.toThrow('pipeline still broken');
    await failing.handleIngestionFailure(extTask, new Error('pipeline still broken'));

    const started = await failing.start(task.id);
    expect(started.status).toBe('retry_scheduled');
    expect(sendTask).not.toHaveBeenCalled();
    expect(pipelineCalls).toBe(2);
    expect(failing.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'INGESTION_FAILED', kind: 'ingestion', attempt: 2 },
    });
    expect(
      failing.steps(task.id).find((candidate) => candidate.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'retry_scheduled', errorCode: 'INGESTION_FAILED' });
    expect(sendControl).not.toHaveBeenCalledWith({ taskId: extTask, action: 'resume' });
    await failing.cancel(task.id);
  });

  it('serializes concurrent chunk replays so one failure produces one attempt and one event', async () => {
    let pipelineCalls = 0;
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => ({
      taskId: request.taskId ?? 'ext',
      chunkCount: 0,
    }));
    const failing = new CollectionService({
      database: handle,
      transport: {
        sendTask,
        sendControl: async () => undefined,
      },
      now: () => new Date(NOW),
      createId: createIds('concurrent-replay'),
      pipeline: async () => {
        pipelineCalls += 1;
        throw new Error('pipeline always fails');
      },
    });
    const task = await failing.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    const step = failing.steps(task.id)[0]!;
    store.updateStep(step.id, { status: 'running', startedAt: NOW });
    const extTask = `${task.id}::etsy`;
    const chunk = payload({ taskId: extTask });

    await expect(failing.handleResult(chunk)).rejects.toThrow('pipeline always fails');
    await failing.handleIngestionFailure(extTask, new Error('pipeline always fails'));
    expect(pipelineCalls).toBe(1);

    await Promise.all([
      failing.replayUnprocessedChunks(),
      failing.replayUnprocessedChunks(),
      failing.replayUnprocessedChunks(),
    ]);

    expect(pipelineCalls).toBe(2);
    const chunkAfter = new CollectionChunkRepository(handle.db).find(extTask, 0, 0);
    expect(chunkAfter?.attemptCount).toBe(2);
    expect(failing.status(task.id)).toMatchObject({
      status: 'retry_scheduled',
      lastFailure: { code: 'INGESTION_FAILED', kind: 'ingestion', attempt: 2 },
    });
    const events = new TaskJobEventRepository(handle.db).listByTask(task.id);
    expect(events.filter((event) => event.type === 'ingestion_failed')).toHaveLength(2);
    expect(events.filter((event) => event.type === 'retry_scheduled')).toHaveLength(2);
    await failing.cancel(task.id);
  });

  it('allows retrying a partial task when a failed sibling collection step exists', async () => {
    let temuAttempts = 0;
    const sends: CollectionTransportRequest[] = [];
    const sendTask = vi.fn(async (request: CollectionTransportRequest) => {
      sends.push(request);
      if (request.platform === 'temu') {
        temuAttempts += 1;
        if (temuAttempts === 1) {
          throw new AppError('INVALID_INPUT', 'Unsupported listing page', { retryable: false });
        }
      }
      return { taskId: request.taskId ?? 'ext', chunkCount: 0 };
    });
    const retrying = new CollectionService({
      database: handle,
      transport: { sendTask },
      now: () => new Date(NOW),
      createId: createIds('partial-retry'),
    });
    const task = await retrying.createTask({ goal: 'wall art', platforms: ['etsy', 'temu'] });

    await retrying.start(task.id);
    await retrying.whenIdle(task.id);
    expect(retrying.status(task.id)?.status).toBe('partial');
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed' });
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'failed' });

    const retried = await retrying.retry(task.id);
    expect(retried.status).toBe('running');
    await retrying.whenIdle(task.id);

    expect(retrying.status(task.id)?.status).toBe('completed');
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:etsy'),
    ).toMatchObject({ status: 'completed', retryCount: 0 });
    expect(
      retrying.steps(task.id).find((step) => step.name === 'collect_marketplace:temu'),
    ).toMatchObject({ status: 'completed', retryCount: 1 });
    expect(sends.at(-1)).toMatchObject({ platform: 'temu', mode: 'resume' });
    expect(sends.filter((request) => request.platform === 'etsy')).toHaveLength(1);
  });

  it('emits task updated when an ingestion failure is recorded for a paused task', async () => {
    const task = await service.createTask({ goal: 'wall art', platforms: ['etsy'] });
    const store = new SqliteResearchTaskStore(handle.db);
    store.updateTask(task.id, { status: 'running', startedAt: NOW });
    await service.pause(task.id);
    const updates: unknown[] = [];
    events.on('research.task.updated', (event) => updates.push(event));

    await service.handleIngestionFailure(`${task.id}::etsy`, new Error('pipeline exploded'));

    expect(updates.at(-1)).toMatchObject({ id: task.id, status: 'paused' });
    const timeline = new TaskJobEventRepository(handle.db).listByTask(task.id);
    expect(timeline.at(-1)).toMatchObject({
      type: 'ingestion_failed',
      code: 'INGESTION_FAILED',
    });
  });
});
