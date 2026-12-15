import type { SessionCollectPayload } from '@product-scout/contracts';
import { SessionCollectPayloadSchema } from '@product-scout/contracts';
import {
  EvidenceRepository,
  ListingRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { runDataPipeline } from '@product-scout/data-engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import { EventBus } from '../events/event-bus.ts';
import { CollectionService } from './collection-service.ts';
import { SqliteResearchTaskStore } from './research-task-store.ts';

const NOW = '2026-12-11T00:00:00.000Z';
const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';

function createIds(prefix: string): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

function sessionPayload(overrides: Partial<SessionCollectPayload> = {}): SessionCollectPayload {
  return SessionCollectPayloadSchema.parse({
    sessionId: SESSION_ID,
    platform: 'etsy',
    query: 'wall art',
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    batchIndex: 0,
    records: [
      {
        platform: 'etsy',
        externalId: '123',
        title: 'Wall art',
        url: 'https://www.etsy.com/listing/123',
      },
    ],
    extractedAt: NOW,
    warnings: [],
    completeness: 1,
    done: false,
    ...overrides,
  });
}

function temuSessionPayload(overrides: Partial<SessionCollectPayload> = {}): SessionCollectPayload {
  return SessionCollectPayloadSchema.parse({
    sessionId: SESSION_ID,
    platform: 'temu',
    query: 'wall art',
    pageUrl: 'https://www.temu.com/search_result.html?search_key=wall+art',
    batchIndex: 0,
    records: [
      {
        platform: 'temu',
        externalId: '456',
        title: 'Temu wall art',
        url: 'https://www.temu.com/goods.html?goods_id=456',
      },
    ],
    extractedAt: NOW,
    warnings: [],
    completeness: 1,
    done: false,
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

describe('CollectionService session ingestion', () => {
  it('creates a running research task on the session id with collection steps', () => {
    const task = service.ensureSessionTask(sessionPayload());

    expect(task).toMatchObject({
      id: SESSION_ID,
      status: 'running',
      platforms: ['etsy'],
      progress: 0,
      createdAt: NOW,
      startedAt: NOW,
    });
    expect(service.steps(SESSION_ID).map((step) => step.name)).toEqual([
      'collect_marketplace:etsy',
      'normalize',
      'persist',
    ]);
  });

  it('ingests a session batch through the existing result pipeline', async () => {
    const outcome = await service.ingestSessionBatch(sessionPayload());

    expect(outcome).toEqual({ status: 'accepted' });
    expect(service.status(SESSION_ID)).toMatchObject({
      status: 'running',
      platforms: ['etsy'],
    });
    expect(service.getStoredResultCount(SESSION_ID)).toBe(1);
    const listing = new ListingRepository(handle.db).findByPlatformExternalId('etsy', '123');
    expect(listing?.title).toBe('Wall art');
  });

  it('keeps the page auth state in evidence metadata', async () => {
    await service.ingestSessionBatch(sessionPayload({ authState: 'authenticated' }));

    const evidence = new EvidenceRepository(handle.db).listBySource('marketplace', 'etsy');
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence.every((entry) => entry.metadata.authState === 'authenticated')).toBe(true);
  });

  it('treats a replayed batch as a no-op and uses batchIndex as the page index', async () => {
    await service.ingestSessionBatch(sessionPayload());
    await service.ingestSessionBatch(
      sessionPayload({
        batchIndex: 1,
        records: [
          {
            platform: 'etsy',
            externalId: '456',
            title: 'Signed print',
            url: 'https://www.etsy.com/listing/456',
          },
        ],
      }),
    );
    await service.ingestSessionBatch(sessionPayload());

    expect(service.getStoredResultCount(SESSION_ID)).toBe(2);
    expect(new ListingRepository(handle.db).findByPlatformExternalId('etsy', '456')).toBeDefined();
  });

  it('completes the task on the done marker without writing an empty chunk', async () => {
    await service.ingestSessionBatch(sessionPayload());
    await service.ingestSessionBatch(
      sessionPayload({ batchIndex: 1, records: [], completeness: 1, done: true }),
    );

    expect(service.status(SESSION_ID)).toMatchObject({ status: 'completed', progress: 1 });
    expect(service.steps(SESSION_ID).every((step) => step.status === 'completed')).toBe(true);
    expect(service.getStoredResultCount(SESSION_ID)).toBe(1);
  });

  it('resumes a pending task instead of creating a duplicate', () => {
    new SqliteResearchTaskStore(handle.db).createTask({
      id: SESSION_ID,
      name: 'manual capture',
      status: 'pending',
      input: { goal: 'wall art', platforms: ['etsy'] },
      platforms: ['etsy'],
      progress: 0,
      createdAt: NOW,
    });

    const task = service.ensureSessionTask(sessionPayload());

    expect(task.status).toBe('running');
    expect(task.id).toBe(SESSION_ID);
    expect(
      handle.sqlite.prepare('SELECT COUNT(*) AS count FROM research_tasks').get() as {
        count: number;
      },
    ).toMatchObject({ count: 1 });
  });

  it('does not resurrect a terminal session task', () => {
    service.ensureSessionTask(sessionPayload());
    service.handleSessionDone(SESSION_ID, 'etsy');
    expect(service.status(SESSION_ID)?.status).toBe('completed');

    const task = service.ensureSessionTask(sessionPayload({ batchIndex: 1 }));
    expect(task.status).toBe('completed');
  });

  it('ingests a retried batch that arrives after the done marker', async () => {
    let failedOnce = false;
    const flaky = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('late'),
      pipeline: async (raw, deps) => {
        if (raw.chunkId === `${SESSION_ID}::etsy:1:0` && !failedOnce) {
          failedOnce = true;
          throw new Error('SQLITE_BUSY');
        }
        return runDataPipeline(raw, deps);
      },
    });

    const batchOne = sessionPayload({
      batchIndex: 1,
      records: [
        {
          platform: 'etsy',
          externalId: '456',
          title: 'Signed print',
          url: 'https://www.etsy.com/listing/456',
        },
      ],
    });

    await flaky.ingestSessionBatch(sessionPayload());
    await expect(flaky.ingestSessionBatch(batchOne)).rejects.toThrow('SQLITE_BUSY');
    await flaky.ingestSessionBatch(
      sessionPayload({ batchIndex: 2, records: [], completeness: 1, done: true }),
    );

    expect(flaky.status(SESSION_ID)).toMatchObject({ status: 'completed', progress: 1 });
    expect(
      new ListingRepository(handle.db).findByPlatformExternalId('etsy', '456'),
    ).toBeUndefined();

    await expect(flaky.ingestSessionBatch(batchOne)).resolves.toEqual({ status: 'accepted' });

    expect(new ListingRepository(handle.db).findByPlatformExternalId('etsy', '456')).toBeDefined();
    expect(flaky.status(SESSION_ID)).toMatchObject({ status: 'completed', progress: 1 });
    expect(flaky.steps(SESSION_ID).every((step) => step.status === 'completed')).toBe(true);
  });

  it('never pauses a running session during startup recovery', () => {
    service.ensureSessionTask(sessionPayload());

    expect(service.recoverInterruptedTasks()).toEqual([]);
    expect(service.status(SESSION_ID)?.status).toBe('running');

    service.handleSessionDone(SESSION_ID, 'etsy');
    expect(service.status(SESSION_ID)).toMatchObject({ status: 'completed', progress: 1 });
    expect(service.steps(SESSION_ID).every((step) => step.status === 'completed')).toBe(true);
  });

  it('promotes a paused session when its next batch arrives', () => {
    service.ensureSessionTask(sessionPayload());
    new SqliteResearchTaskStore(handle.db).updateTask(SESSION_ID, { status: 'paused' });
    expect(service.status(SESSION_ID)?.status).toBe('paused');

    const task = service.ensureSessionTask(sessionPayload({ batchIndex: 1 }));

    expect(task.status).toBe('running');
    expect(service.status(SESSION_ID)?.status).toBe('running');
  });

  it('rejects dispatch-style pause, resume and rerun for sessions', async () => {
    const task = service.ensureSessionTask(sessionPayload());

    await expect(service.pause(task.id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(service.resume(task.id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(() => service.rerunStep(task.id, 'missing-step')).toThrow(
      /session capture steps cannot be rerun/,
    );
  });

  it('rejects starting a session through the task dispatcher', async () => {
    const task = service.ensureSessionTask(sessionPayload());
    const dispatched = new CollectionService({
      database: handle,
      now: () => new Date(NOW),
      createId: createIds('dispatched'),
      transport: {
        sendTask: async () => ({ taskId: task.id, chunkCount: 0 }),
      },
    });

    await expect(dispatched.start(task.id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('rejects a batch whose platform does not match the session step', async () => {
    service.ensureSessionTask(sessionPayload());

    await expect(service.ingestSessionBatch(temuSessionPayload())).rejects.toMatchObject({
      code: 'INVALID_PAYLOAD',
      retryable: false,
    });

    expect(service.getStoredResultCount(SESSION_ID)).toBe(0);
    expect(service.status(SESSION_ID)?.platforms).toEqual(['etsy']);
    expect(
      new ListingRepository(handle.db).findByPlatformExternalId('temu', '456'),
    ).toBeUndefined();
  });
});
