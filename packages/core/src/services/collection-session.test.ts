import type { SessionCollectPayload } from '@product-scout/contracts';
import { SessionCollectPayloadSchema } from '@product-scout/contracts';
import {
  EvidenceRepository,
  ListingRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { SqliteTaskStore } from '@product-scout/task-engine';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import { EventBus } from '../events/event-bus.ts';
import { CollectionService } from './collection-service.ts';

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
    new SqliteTaskStore(handle.db).createTask({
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
});
