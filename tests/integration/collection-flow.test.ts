import type {
  CollectResultPayload,
  CollectTaskPayload,
  CollectionEvent,
  MessageEnvelope,
} from '@product-scout/contracts';
import {
  CollectionChunkRepository,
  ListingRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ExtensionGateway } from '../../apps/desktop/src/main/channel/gateway.ts';
import {
  CollectionService,
  type CollectionTransport,
} from '../../packages/core/src/services/collection-service.ts';
import { EventBus } from '../../packages/core/src/events/event-bus.ts';
import { createTestDatabase } from '../fixtures/database/seed.ts';

const NOW = '2026-12-07T00:00:00.000Z';

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

function envelope(id: string, type: string, payload: Record<string, unknown>): MessageEnvelope {
  return {
    id,
    version: '1',
    type,
    timestamp: NOW,
    source: 'extension',
    target: 'desktop',
    payload,
  };
}

let handle: DatabaseHandle;
let gateway: ExtensionGateway | undefined;

beforeEach(() => {
  handle = createTestDatabase();
});

afterEach(() => {
  gateway?.dispose();
  gateway = undefined;
  handle.close();
});

describe('collection flow', () => {
  it('persists a result once even when the same chunk arrives twice', async () => {
    const collection = new CollectionService({ database: handle });

    const payload: CollectResultPayload = {
      taskId: 'task-1',
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=wall+art',
      records: [{ externalId: '123', title: 'Wall art' }],
      extractedAt: NOW,
      chunkIndex: 1,
      totalChunks: 1,
      warnings: [],
    };

    await collection.handleResult(payload);
    await collection.handleResult(payload);

    expect(collection.getStoredResultCount('task-1')).toBe(1);
  });

  it('persists a reviews result into the reviews table without creating listings', async () => {
    const collection = new CollectionService({ database: handle });

    const listingPayload: CollectResultPayload = {
      taskId: 'task-1',
      platform: 'etsy',
      action: 'search',
      pageUrl: 'https://www.etsy.com/search?q=wall+art',
      records: [
        { externalId: 'listing-1', title: 'Wall art', url: 'https://www.etsy.com/listing/1' },
      ],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
      authState: 'authenticated',
    };
    await collection.handleResult(listingPayload);

    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', 'listing-1');
    expect(listing).toBeDefined();
    if (listing === undefined) {
      return;
    }

    const reviewsPayload: CollectResultPayload = {
      taskId: 'task-1',
      platform: 'etsy',
      action: 'reviews',
      pageUrl: 'https://www.etsy.com/listing/1/reviews',
      records: [
        {
          listingId: 'listing-1',
          externalId: 'review-1',
          rating: 5,
          content: 'Exactly as pictured',
          createdAt: NOW,
          collectedAt: NOW,
        },
      ],
      extractedAt: NOW,
      pageIndex: 1,
      chunkIndex: 0,
      warnings: [],
      authState: 'authenticated',
    };
    await collection.handleResult(reviewsPayload);

    const reviews = handle.sqlite
      .prepare('SELECT external_id, rating, content FROM reviews WHERE listing_id = ?')
      .all(listing.id) as Array<{ external_id: string; rating: number; content: string }>;
    expect(reviews).toEqual([
      { external_id: 'review-1', rating: 5, content: 'Exactly as pictured' },
    ]);

    const listingCount = handle.sqlite
      .prepare('SELECT COUNT(*) AS count FROM platform_listings')
      .get() as { count: number };
    expect(listingCount.count).toBe(1);
    expect(new CollectionChunkRepository(handle.db).isProcessed('task-1', 1, 0)).toBe(true);
  });

  it('rejects a reviews chunk before its listing and persists the replay afterwards', async () => {
    const collection = new CollectionService({ database: handle });

    const reviewsPayload: CollectResultPayload = {
      taskId: 'task-reviews-first',
      platform: 'etsy',
      action: 'reviews',
      pageUrl: 'https://www.etsy.com/listing/1/reviews',
      records: [
        {
          listingId: 'listing-1',
          externalId: 'review-1',
          rating: 5,
          content: 'Exactly as pictured',
          createdAt: NOW,
          collectedAt: NOW,
        },
      ],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    };

    await expect(collection.handleResult(reviewsPayload)).rejects.toMatchObject({
      code: 'INVALID_DATA',
      retryable: true,
    });
    expect(new CollectionChunkRepository(handle.db).isProcessed('task-reviews-first', 0, 0)).toBe(
      false,
    );

    const listingPayload: CollectResultPayload = {
      taskId: 'task-reviews-first',
      platform: 'etsy',
      action: 'search',
      pageUrl: 'https://www.etsy.com/search?q=wall+art',
      records: [
        { externalId: 'listing-1', title: 'Wall art', url: 'https://www.etsy.com/listing/1' },
      ],
      extractedAt: NOW,
      pageIndex: 0,
      chunkIndex: 1,
      warnings: [],
    };
    await collection.handleResult(listingPayload);

    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', 'listing-1');
    expect(listing).toBeDefined();
    if (listing === undefined) {
      return;
    }

    await collection.handleResult(reviewsPayload);

    const reviews = handle.sqlite
      .prepare('SELECT external_id, rating, content FROM reviews WHERE listing_id = ?')
      .all(listing.id) as Array<{ external_id: string; rating: number; content: string }>;
    expect(reviews).toEqual([
      { external_id: 'review-1', rating: 5, content: 'Exactly as pictured' },
    ]);
    expect(new CollectionChunkRepository(handle.db).isProcessed('task-reviews-first', 0, 0)).toBe(
      true,
    );
  });

  it('runs create task -> collect.task -> accepted -> result -> completed', async () => {
    const events = new EventBus();
    const ids = createIds('flow');
    const sent: MessageEnvelope[] = [];
    const extensionEvents: CollectionEvent[] = [];

    let collection: CollectionService;
    const gatewayInstance = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
        if (message.type === 'collect.task') {
          simulateExtension(message);
        }
      },
      acceptTimeoutMs: 2_000,
      createId: ids,
      now: () => new Date(NOW),
    });
    gateway = gatewayInstance;
    gatewayInstance.onEvent((event) => extensionEvents.push(event));

    const transport: CollectionTransport = {
      sendTask: (request) => gatewayInstance.sendTask(request),
    };

    collection = new CollectionService({
      database: handle,
      events,
      transport,
      now: () => new Date(NOW),
      createId: createIds('research'),
    });

    function simulateExtension(message: MessageEnvelope): void {
      const task = message.payload as CollectTaskPayload;
      const taskId = task.taskId;

      queueMicrotask(() => {
        gatewayInstance.handleEnvelope(envelope(ids(), 'task.accepted', { taskId }));
        gatewayInstance.handleEnvelope(envelope(ids(), 'task.progress', { taskId, progress: 0.5 }));

        const result: CollectResultPayload = {
          taskId,
          platform: task.platform,
          pageUrl: task.url,
          records: [
            {
              externalId: 'listing-1',
              title: 'Botanical Wall Art',
              url: 'https://www.etsy.com/listing/1',
              price: '$24.00',
              currency: 'USD',
            },
          ],
          extractedAt: NOW,
          pageIndex: 0,
          chunkIndex: 0,
          totalChunks: 1,
          warnings: [],
        };

        void collection.handleResult(result).then(() => {
          gatewayInstance.handleEnvelope(envelope(ids(), 'collect.result', { ...result }));
          gatewayInstance.handleEnvelope(envelope(ids(), 'task.completed', { taskId }));
        });
      });
    }

    const completed = new Promise<void>((resolve) => {
      events.on('research.task.updated', (task) => {
        if (task.status === 'completed') {
          resolve();
        }
      });
    });

    const task = await collection.createTask({ goal: 'botanical wall art', platforms: ['etsy'] });
    await collection.start(task.id);
    await completed;

    const collectTask = sent.find((message) => message.type === 'collect.task');
    expect(collectTask).toMatchObject({
      source: 'desktop',
      target: 'extension',
      payload: {
        taskId: `${task.id}::etsy`,
        platform: 'etsy',
        action: 'search',
      },
    });

    expect(extensionEvents.map((event) => event.type)).toEqual([
      'task.accepted',
      'task.progress',
      'task.completed',
    ]);
    expect(collection.status(task.id)).toMatchObject({ status: 'completed', progress: 1 });
    expect(collection.getStoredResultCount(task.id)).toBe(1);
    expect(
      new ListingRepository(handle.db).findByPlatformExternalId('etsy', 'listing-1'),
    ).toMatchObject({ title: 'Botanical Wall Art' });
  });
});
