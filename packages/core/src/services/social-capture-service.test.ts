import { createHash } from 'node:crypto';

import type {
  SocialCaptureBatchPayload,
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialCaptureTask,
} from '@product-scout/contracts';
import {
  EvidenceRepository,
  KeywordRepository,
  ListingRepository,
  NicheRepository,
  OpportunityRepository,
  SocialCommentRepository,
  SocialIngestRunRepository,
  SocialMetricRepository,
  SocialPostListingRepository,
  SocialPostRepository,
  SocialSignalRepository,
  SocialTrendRepository,
  type DatabaseHandle,
} from '@product-scout/database';
import { afterEach, describe, expect, it } from 'vitest';

import { createTestDatabase } from '../../../../tests/fixtures/database/seed.ts';
import { createCoreContainer } from '../container.ts';
import {
  SocialCaptureService,
  type SocialCaptureTransport,
  type StartSocialCaptureTaskInput,
} from './social-capture-service.ts';
import { SocialIngestService, type SocialSignalSubject } from './social-ingest-service.ts';
import { createSocialProductLinkResolver } from './social-product-link-resolver.ts';
import { SocialSubjectResolver } from './social-subject-resolver.ts';

const NOW = '2026-12-12T12:00:00.000Z';

const openDatabases: DatabaseHandle[] = [];

function testDatabase(): DatabaseHandle {
  const database = createTestDatabase();
  openDatabases.push(database);
  return database;
}

afterEach(() => {
  for (const database of openDatabases.splice(0)) {
    database.close();
  }
});

class FakeTransport implements SocialCaptureTransport {
  connected: boolean;
  failStart: Error | undefined;
  onStartTask: ((task: SocialCaptureTask) => void) | undefined;
  readonly tasks: SocialCaptureTask[] = [];
  readonly cancelled: string[] = [];

  constructor(
    options: {
      connected?: boolean;
      failStart?: Error;
      onStartTask?: (task: SocialCaptureTask) => void;
    } = {},
  ) {
    this.connected = options.connected ?? true;
    this.failStart = options.failStart;
    this.onStartTask = options.onStartTask;
  }

  isConnected(): boolean {
    return this.connected;
  }

  async startTask(task: SocialCaptureTask): Promise<void> {
    this.onStartTask?.(task);
    if (this.failStart !== undefined) {
      throw this.failStart;
    }
    this.tasks.push(task);
  }

  async cancelTask(taskId: string): Promise<void> {
    this.cancelled.push(taskId);
  }
}

interface Harness {
  database: DatabaseHandle;
  service: SocialCaptureService;
  transport: FakeTransport;
  runs: SocialIngestRunRepository;
  posts: SocialPostRepository;
  comments: SocialCommentRepository;
  signals: SocialSignalRepository;
  trends: SocialTrendRepository;
  evidence: EvidenceRepository;
  keywords: KeywordRepository;
  listings: ListingRepository;
}

function createHarness(
  options: {
    connected?: boolean;
    failStart?: Error;
    transport?: boolean;
    onStartTask?: (task: SocialCaptureTask) => void;
  } = {},
): Harness {
  const database = testDatabase();
  const runs = new SocialIngestRunRepository(database.db);
  const posts = new SocialPostRepository(database.db);
  const comments = new SocialCommentRepository(database.db);
  const metrics = new SocialMetricRepository(database.db);
  const postListings = new SocialPostListingRepository(database.db);
  const signals = new SocialSignalRepository(database.db);
  const trends = new SocialTrendRepository(database.db);
  const evidence = new EvidenceRepository(database.db);
  const keywords = new KeywordRepository(database.db);
  const listings = new ListingRepository(database.db);
  const niches = new NicheRepository(database.db);
  const opportunities = new OpportunityRepository(database.db);

  const transport = new FakeTransport({
    ...(options.connected === undefined ? {} : { connected: options.connected }),
    ...(options.failStart === undefined ? {} : { failStart: options.failStart }),
    ...(options.onStartTask === undefined ? {} : { onStartTask: options.onStartTask }),
  });

  let counter = 0;
  const ingest = new SocialIngestService({
    database,
    repositories: { posts, comments, metrics, postListings, signals, evidence },
    productLinkResolver: createSocialProductLinkResolver({ listings }),
    now: () => new Date(NOW),
  });

  const subjectResolver = new SocialSubjectResolver({
    listings,
    keywords,
    niches,
    opportunities,
  });

  const service = new SocialCaptureService({
    ingest,
    subjectResolver,
    repositories: {
      runs,
      posts,
      comments,
      metrics,
      postListings,
      listings,
      evidence,
      trends,
    },
    ...(options.transport === false ? {} : { transport }),
    now: () => new Date(NOW),
    createId: () => `run-${++counter}`,
  });

  return {
    database,
    service,
    transport,
    runs,
    posts,
    comments,
    signals,
    trends,
    evidence,
    keywords,
    listings,
  };
}

function redditRecord(externalId = 'r-1'): SocialCaptureRecord {
  const url = `https://www.reddit.com/r/ceramics/comments/${externalId}/mug/`;
  return {
    schemaVersion: 1,
    captureId: `capture-${externalId}`,
    platform: 'reddit',
    externalId,
    kind: 'post',
    url,
    title: 'Stoneware mug',
    text: 'A demo post about a wheel-thrown stoneware mug.',
    publishedAt: '2026-12-11T10:00:00.000Z',
    author: { externalId: `author-${externalId}`, handle: `u/${externalId}` },
    metrics: { likeCount: 12, commentCount: 3 },
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: url,
      capturedAt: NOW,
    },
  };
}

function redditComment(externalId: string, text: string): SocialCaptureComment {
  return {
    schemaVersion: 1,
    captureId: `capture-${externalId}`,
    platform: 'reddit',
    postExternalId: 'r-1',
    externalId,
    text,
    publishedAt: '2026-12-11T11:00:00.000Z',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: 'https://www.reddit.com/r/ceramics/comments/r-1/mug/',
      capturedAt: NOW,
    },
  };
}

function payload(overrides: Partial<SocialCaptureBatchPayload> = {}): SocialCaptureBatchPayload {
  return {
    batchId: 'b1',
    taskId: 'run-1',
    platform: 'reddit',
    mode: 'task',
    batchIndex: 0,
    records: [redditRecord()],
    done: false,
    warnings: [],
    capturedAt: NOW,
    ...overrides,
  };
}

function taskInput(subject: SocialSignalSubject): StartSocialCaptureTaskInput {
  return {
    platform: 'reddit',
    target: { kind: 'search', query: 'ceramic mug' },
    depth: 'posts_metrics_comments',
    subject,
  };
}

function countRows(database: DatabaseHandle, table: string): number {
  const row = database.sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as {
    count: number;
  };
  return row.count;
}

describe('SocialCaptureService.startTask', () => {
  it('fails to start without a connected extension', async () => {
    const harness = createHarness({ connected: false });
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    await expect(
      harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id })),
    ).rejects.toThrow(/extension is not connected/i);

    expect(harness.runs.list()).toHaveLength(0);
    expect(harness.transport.tasks).toHaveLength(0);
  });

  it('fails without a transport and leaves no run behind', async () => {
    const harness = createHarness({ transport: false });
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    await expect(
      harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id })),
    ).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' });
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('creates a pending run and sends the task with defaults', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      maxItems: 25,
      adapterVersion: 'reddit-v1',
      extensionVersion: '0.4.0',
    });

    expect(started.status).toBe('pending');
    expect(harness.transport.tasks).toHaveLength(1);
    expect(harness.transport.tasks[0]).toMatchObject({
      taskId: started.runId,
      platform: 'reddit',
      target: { kind: 'search', query: 'ceramic mug' },
      depth: 'posts_metrics_comments',
      maxItems: 25,
      maxPages: 5,
      maxDetailPosts: 10,
      maxCommentsPerPost: 100,
      maxComments: 500,
      subject: { type: 'keyword', id: keyword.id },
    });

    expect(harness.runs.findById(started.runId)).toMatchObject({
      kind: 'user-assisted',
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      mode: 'task',
      status: 'pending',
      platforms: ['reddit'],
      query: 'ceramic mug',
      target: {
        kind: 'search',
        query: 'ceramic mug',
        depth: 'posts_metrics_comments',
        caps: {
          maxItems: 25,
          maxPages: 5,
          maxDetailPosts: 10,
          maxCommentsPerPost: 100,
          maxComments: 500,
        },
      },
      subject: { type: 'keyword', id: keyword.id },
      adapterVersion: 'reddit-v1',
      extensionVersion: '0.4.0',
      windowDeclared: false,
      postCount: 0,
      commentCount: 0,
    });
  });

  it('persists a declared window and marks it as declared', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      window: { from: '2026-12-01T00:00:00.000Z', to: NOW },
    });

    expect(harness.runs.findById(started.runId)).toMatchObject({
      windowDeclared: true,
      windowFrom: '2026-12-01T00:00:00.000Z',
      windowTo: NOW,
    });
    expect(harness.transport.tasks[0]?.window).toEqual({
      from: '2026-12-01T00:00:00.000Z',
      to: NOW,
    });
  });

  it('rejects caps above the wire contract without creating a run', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    await expect(
      harness.service.startTask({
        ...taskInput({ type: 'keyword', id: keyword.id }),
        maxItems: 0,
      }),
    ).rejects.toThrow(/invalid capture task/i);
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('rejects an unknown subject before creating a run', async () => {
    const harness = createHarness();

    await expect(
      harness.service.startTask(taskInput({ type: 'keyword', id: 'missing-keyword' })),
    ).rejects.toThrow(/unknown keyword subject/i);
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('marks the run failed when the transport cannot send the task', async () => {
    const harness = createHarness({ failStart: new Error('socket closed') });
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    await expect(
      harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id })),
    ).rejects.toThrow('socket closed');

    const runs = harness.runs.list();
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      status: 'failed',
      completedAt: NOW,
      errorCount: 1,
      errors: [{ code: 'CAPTURE_START_FAILED', message: 'socket closed' }],
    });
  });

  it('does not overwrite a run terminalized while the transport was starting', async () => {
    let harness!: Harness;
    harness = createHarness({
      failStart: new Error('socket closed'),
      onStartTask: (task) => {
        harness.runs.complete(task.taskId, { status: 'cancelled', completedAt: NOW });
      },
    });
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    await expect(
      harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id })),
    ).rejects.toThrow('socket closed');

    expect(harness.runs.list()).toHaveLength(1);
    expect(harness.runs.list()[0]).toMatchObject({
      status: 'cancelled',
      completedAt: NOW,
      errorCount: 0,
      errors: [],
    });
  });
});

describe('SocialCaptureService.handleBatch', () => {
  it('rejects a session batch without a subject', async () => {
    const harness = createHarness();

    const ack = await harness.service.handleBatch(
      payload({ mode: 'session', sessionId: 'session-1', taskId: undefined }),
    );

    expect(ack.status).toBe('rejected');
    expect(ack.errorCode).toBe('SUBJECT_REQUIRED');
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('rejects a task batch whose run does not exist', async () => {
    const harness = createHarness();

    const ack = await harness.service.handleBatch(payload({ batchId: 'b9', taskId: 'missing' }));

    expect(ack).toMatchObject({ batchId: 'b9', status: 'rejected', errorCode: 'NOT_FOUND' });
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('appends two batches, dedupes the second, and finalizes once', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const first = await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId }),
    );
    const replay = await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId }),
    );
    const done = await harness.service.handleBatch(
      payload({ batchId: 'b2', taskId: started.runId, records: [], done: true }),
    );

    expect(first.status).toBe('accepted');
    expect(replay.status).toBe('accepted');
    expect(done.status).toBe('accepted');
    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.postCount).toBe(1);
    expect(run?.batchIds).toEqual(['b1', 'b2']);
    expect(run?.postIds).toHaveLength(1);
  });

  it('does not write or count a replayed batch twice', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(payload({ batchId: 'b1', taskId: started.runId }));
    const evidenceAfterFirst = countRows(harness.database, 'evidence');
    const recordsAfterFirst = countRows(harness.database, 'social_posts');

    const replay = await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId }),
    );

    expect(replay.status).toBe('accepted');
    expect(countRows(harness.database, 'evidence')).toBe(evidenceAfterFirst);
    expect(countRows(harness.database, 'social_posts')).toBe(recordsAfterFirst);
    expect(harness.runs.findById(started.runId)).toMatchObject({
      postCount: 1,
      recordCount: 1,
      importedCount: 1,
      batchIds: ['b1'],
    });
  });

  it('finalizes a replayed done batch when the run is still running', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, done: true }),
    );
    expect(harness.runs.findById(started.runId)?.status).toBe('completed');

    // Simulate a lost acknowledgement: the batch is recorded and terminal, but
    // the daemon restarted before it could report the final status.
    harness.runs.update(started.runId, { status: 'running', completedAt: null });
    const replay = await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, done: true }),
    );

    expect(replay.status).toBe('accepted');
    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'completed',
      completedAt: NOW,
    });
  });

  it('records each envelope warning once and keeps the newest 50', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const first = Array.from({ length: 50 }, (_, index) => `warn-a-${index}`);
    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, warnings: first }),
    );
    const afterFirst = harness.runs.findById(started.runId)?.warnings ?? [];
    expect(afterFirst).toHaveLength(50);
    expect(afterFirst.filter((warning) => warning === 'warn-a-0')).toHaveLength(1);

    const second = Array.from({ length: 50 }, (_, index) => `warn-b-${index}`);
    await harness.service.handleBatch(
      payload({
        batchId: 'b2',
        taskId: started.runId,
        records: [redditRecord('r-2')],
        warnings: second,
      }),
    );
    const afterSecond = harness.runs.findById(started.runId)?.warnings ?? [];
    expect(afterSecond).toHaveLength(50);
    expect(afterSecond).toContain('warn-b-0');
    expect(afterSecond).not.toContain('warn-a-0');
  });

  it('rejects a batch from another platform', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const ack = await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        platform: 'tiktok',
        records: [{ ...redditRecord('t-1'), platform: 'tiktok' }],
      }),
    );

    expect(ack).toMatchObject({
      batchId: 'b1',
      status: 'rejected',
      errorCode: 'PLATFORM_MISMATCH',
    });
    expect(countRows(harness.database, 'social_posts')).toBe(0);
    expect(harness.runs.findById(started.runId)?.batchIds).toEqual([]);
  });

  it('creates a session run from the first batch subject', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    const ack = await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        mode: 'session',
        sessionId: 'session-1',
        taskId: undefined,
        session: { subject: { type: 'keyword', id: keyword.id }, query: 'ceramic mugs' },
      }),
    );

    expect(ack.status).toBe('accepted');
    expect(harness.transport.tasks).toHaveLength(0);
    expect(harness.runs.findById('session-1')).toMatchObject({
      mode: 'session',
      status: 'running',
      platforms: ['reddit'],
      query: 'ceramic mugs',
      subject: { type: 'keyword', id: keyword.id },
      postCount: 1,
      windowFrom: NOW,
      windowTo: NOW,
      batchIds: ['b1'],
    });
  });

  it('extends a session window back to the earliest observed provenance', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const earlier = '2026-12-10T09:00:00.000Z';
    const earlyRecord = redditRecord('r-early');

    const ack = await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        mode: 'session',
        sessionId: 'session-1',
        taskId: undefined,
        session: { subject: { type: 'keyword', id: keyword.id } },
        capturedAt: NOW,
        records: [
          {
            ...earlyRecord,
            provenance: { ...earlyRecord.provenance, capturedAt: earlier },
          },
        ],
      }),
    );

    expect(ack.status).toBe('accepted');
    // The first batch's capture time is NOW, but its record was observed
    // earlier; the derived window must cover the observation.
    expect(harness.runs.findById('session-1')).toMatchObject({
      windowFrom: earlier,
      windowTo: NOW,
    });
  });

  it('rejects a task batch that points at a session run', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        mode: 'session',
        sessionId: 'session-1',
        taskId: undefined,
        session: { subject: { type: 'keyword', id: keyword.id } },
      }),
    );

    const ack = await harness.service.handleBatch(
      payload({ batchId: 'b2', mode: 'task', taskId: 'session-1' }),
    );

    expect(ack).toMatchObject({ status: 'rejected', errorCode: 'INVALID_INPUT' });
    expect(ack.message).toMatch(/browsing session, not a task/i);
    expect(harness.runs.findById('session-1')?.batchIds).toEqual(['b1']);
  });

  it('rejects a session batch whose session id matches a task run', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const ack = await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        mode: 'session',
        sessionId: started.runId,
        taskId: undefined,
        session: { subject: { type: 'keyword', id: keyword.id } },
      }),
    );

    expect(ack).toMatchObject({ status: 'rejected', errorCode: 'INVALID_INPUT' });
    expect(ack.message).toMatch(/task run, not a browsing session/i);
    expect(harness.runs.findById(started.runId)?.batchIds).toEqual([]);
  });

  it('rejects a session whose first subject does not exist', async () => {
    const harness = createHarness();

    const ack = await harness.service.handleBatch(
      payload({
        mode: 'session',
        sessionId: 'session-1',
        taskId: undefined,
        session: { subject: { type: 'keyword', id: 'missing-keyword' } },
      }),
    );

    expect(ack).toMatchObject({ status: 'rejected', errorCode: 'SUBJECT_INVALID' });
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('rejects a malformed payload without writing', async () => {
    const harness = createHarness();
    const malformed = {
      batchId: 'b1',
      platform: 'reddit',
      mode: 'task',
      batchIndex: 0,
      records: [],
      done: false,
      warnings: [],
      capturedAt: NOW,
    } as unknown as SocialCaptureBatchPayload;

    const ack = await harness.service.handleBatch(malformed);

    expect(ack).toMatchObject({ batchId: 'b1', status: 'rejected', errorCode: 'INVALID_BATCH' });
    expect(harness.runs.list()).toHaveLength(0);
  });

  it('fails a done marker that carried no rows instead of completing it', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const ack = await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, records: [], done: true }),
    );

    expect(ack.status).toBe('accepted');
    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('failed');
    expect(run?.warnings).toContain('capture finished without any posts or comments');
  });

  it('marks a run partial when rows succeeded and errors were reported', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const ack = await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [redditRecord('r-1')],
        comments: [
          { ...redditComment('orphan-1', 'The lid leaks'), postExternalId: 'missing-post' },
        ],
        done: true,
      }),
    );

    expect(ack.status).toBe('accepted');
    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'partial',
      postCount: 1,
      errorCount: 1,
    });
  });

  it('never resurrects a run cancelled while its batch was in flight', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const inFlight = harness.service.handleBatch(payload({ batchId: 'b1', taskId: started.runId }));
    const cancelled = await harness.service.cancel(started.runId);
    expect(cancelled.status).toBe('cancelled');

    const ack = await inFlight;
    expect(ack.status).toBe('accepted');
    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'cancelled',
      postCount: 0,
      commentCount: 0,
      batchIds: [],
    });
  });

  it('does not move a declared window when a later batch is observed outside it', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      window: { from: '2026-12-10T00:00:00.000Z', to: '2026-12-11T00:00:00.000Z' },
    });

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, capturedAt: '2026-12-12T00:00:00.000Z' }),
    );

    expect(harness.runs.findById(started.runId)).toMatchObject({
      windowDeclared: true,
      windowFrom: '2026-12-10T00:00:00.000Z',
      windowTo: '2026-12-11T00:00:00.000Z',
    });
  });

  it('ignores batches after cancellation', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.cancel(started.runId);
    const ack = await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId }),
    );

    expect(ack.status).toBe('accepted');
    expect(countRows(harness.database, 'social_posts')).toBe(0);
    expect(harness.runs.findById(started.runId)?.postCount).toBe(0);
  });
});

describe('SocialCaptureService.handleStatus', () => {
  it('moves accepted to running without persisting progress counters', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    harness.service.handleStatus({ taskId: started.runId, status: 'accepted' });
    expect(harness.runs.findById(started.runId)?.status).toBe('running');

    harness.service.handleStatus({ taskId: started.runId, status: 'running' });
    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'running',
      postCount: 0,
      commentCount: 0,
    });

    harness.service.handleStatus({
      taskId: started.runId,
      status: 'running',
      progress: { posts: 4, comments: 2, pages: 1 },
    });
    // Counts are per accepted batch (design §7.3); progress never inflates
    // them, or the accepted batches would be counted twice.
    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'running',
      postCount: 0,
      commentCount: 0,
      recordCount: 0,
    });
  });

  it('finalizes a completed status idempotently', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));
    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, done: true }),
    );

    const signalsAfterBatch = countRows(harness.database, 'social_signals');
    harness.service.handleStatus({ taskId: started.runId, status: 'completed' });

    expect(harness.runs.findById(started.runId)?.status).toBe('completed');
    expect(countRows(harness.database, 'social_signals')).toBe(signalsAfterBatch);
  });

  it('records a failed status once and never overwrites a terminal run', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    harness.service.handleStatus({
      taskId: started.runId,
      status: 'failed',
      errorCode: 'BLOCKED',
      message: 'the platform blocked the capture',
    });
    harness.service.handleStatus({ taskId: started.runId, status: 'completed' });

    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'failed',
      completedAt: NOW,
      errorCount: 1,
      errors: [{ code: 'BLOCKED', message: 'the platform blocked the capture' }],
    });
  });

  it('marks a cancelled status as cancelled', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    harness.service.handleStatus({ taskId: started.runId, status: 'cancelled' });

    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'cancelled',
      completedAt: NOW,
    });
  });

  it('fails a progress-only completed status instead of trusting progress', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    harness.service.handleStatus({
      taskId: started.runId,
      status: 'running',
      progress: { posts: 4, comments: 2, pages: 1 },
    });
    harness.service.handleStatus({ taskId: started.runId, status: 'completed' });

    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'failed',
      postCount: 0,
      commentCount: 0,
      recordCount: 0,
      completedAt: NOW,
    });
    // No rows were written, so there is no mention-volume observation to keep.
    expect(harness.trends.listLatest()).toEqual([]);
  });

  it('cancels a run and calls the transport for a task run', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const cancelled = await harness.service.cancel(started.runId);

    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.completedAt).toBe(NOW);
    expect(harness.transport.cancelled).toEqual([started.runId]);

    const again = await harness.service.cancel(started.runId);
    expect(again.status).toBe('cancelled');
    expect(harness.transport.cancelled).toEqual([started.runId]);
  });

  it('does not call the transport when cancelling a session', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    await harness.service.handleBatch(
      payload({
        mode: 'session',
        sessionId: 'session-1',
        taskId: undefined,
        session: { subject: { type: 'keyword', id: keyword.id } },
      }),
    );

    const cancelled = await harness.service.cancel('session-1');

    expect(cancelled.status).toBe('cancelled');
    expect(harness.transport.cancelled).toEqual([]);
  });

  it('rejects cancelling an unknown run', async () => {
    const harness = createHarness();
    await expect(harness.service.cancel('missing')).rejects.toThrow(/unknown social capture run/i);
  });
});

describe('SocialCaptureService.sweepIdleSessions', () => {
  function createRunningSession(
    runs: SocialIngestRunRepository,
    id: string,
    createdAt: string,
    mode: 'task' | 'session' = 'session',
  ): void {
    runs.create({
      id,
      kind: 'user-assisted',
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      mode,
      platforms: ['reddit'],
      status: 'running',
      startedAt: createdAt,
      createdAt,
    });
  }

  it('finalizes only sessions idle for more than 30 minutes', () => {
    const harness = createHarness();
    createRunningSession(harness.runs, 'session-old', '2026-12-12T10:00:00.000Z');
    createRunningSession(harness.runs, 'session-fresh', '2026-12-12T11:45:00.000Z');
    createRunningSession(harness.runs, 'task-old', '2026-12-12T09:00:00.000Z', 'task');

    const swept = harness.service.sweepIdleSessions(new Date(NOW));

    expect(swept).toBe(1);
    expect(harness.runs.findById('session-old')).toMatchObject({
      status: 'partial',
      completedAt: NOW,
    });
    expect(harness.runs.findById('session-old')?.warnings).toContain(
      'session session-old finalized after 30 minutes without a batch',
    );
    expect(harness.runs.findById('session-fresh')?.status).toBe('running');
    expect(harness.runs.findById('task-old')?.status).toBe('running');
  });

  it('keeps a restarted session whose last batch window is recent', () => {
    const harness = createHarness();
    harness.runs.create({
      id: 'session-restarted',
      kind: 'user-assisted',
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      mode: 'session',
      platforms: ['reddit'],
      status: 'running',
      windowFrom: '2026-12-12T09:00:00.000Z',
      windowTo: '2026-12-12T11:50:00.000Z',
      startedAt: '2026-12-12T08:00:00.000Z',
      createdAt: '2026-12-12T08:00:00.000Z',
    });
    harness.runs.create({
      id: 'session-stale-window',
      kind: 'user-assisted',
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      mode: 'session',
      platforms: ['reddit'],
      status: 'running',
      windowFrom: '2026-12-12T09:00:00.000Z',
      windowTo: '2026-12-12T10:00:00.000Z',
      startedAt: '2026-12-12T08:00:00.000Z',
      createdAt: '2026-12-12T08:00:00.000Z',
    });

    const swept = harness.service.sweepIdleSessions(new Date(NOW));

    expect(swept).toBe(1);
    // windowTo is the persisted activity proxy after a daemon restart: an old
    // startedAt must not close a session that is still streaming.
    expect(harness.runs.findById('session-restarted')?.status).toBe('running');
    expect(harness.runs.findById('session-stale-window')?.status).toBe('partial');
  });

  it('sweeps stale sessions on each accepted batch', async () => {
    const harness = createHarness();
    createRunningSession(harness.runs, 'session-old', '2026-12-12T10:00:00.000Z');
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(payload({ batchId: 'b1', taskId: started.runId }));

    expect(harness.runs.findById('session-old')?.status).toBe('partial');
    expect(harness.runs.findById(started.runId)?.status).toBe('running');
  });
});

describe('SocialCaptureService finalization', () => {
  it('writes mention-volume signals and a trend point for a query capture', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(payload({ batchId: 'b1', taskId: started.runId }));
    await harness.service.handleBatch(
      payload({ batchId: 'b2', taskId: started.runId, records: [], done: true }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    const signals = harness.signals.listBySubject('keyword', keyword.id);
    expect(signals.map((signal) => signal.signalType)).toContain('demand');
    for (const signal of signals) {
      expect(signal.evidenceIds.length).toBeGreaterThan(0);
    }

    const points = harness.trends.listLatest();
    expect(points).toHaveLength(1);
    const point = points[0];
    expect(point).toBeDefined();
    if (point === undefined) {
      return;
    }
    expect(point).toMatchObject({
      platform: 'reddit',
      provider: 'chrome-extension',
      term: 'ceramic mug',
      termKind: 'keyword',
      observedAt: NOW,
      value: 1,
      sourceRunId: started.runId,
    });
    expect(point.evidenceId).toBeDefined();
    const evidence =
      point.evidenceId === undefined ? undefined : harness.evidence.findById(point.evidenceId);
    expect(evidence).toMatchObject({
      sourceType: 'inferred',
      sourceId: started.runId,
      methodology: 'capture-run mention volume; not search demand or sales',
      normalizedValue: '1',
    });
  });

  it('labels a hashtag query as a hashtag term', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('#ceramicmug');
    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      target: { kind: 'search', query: '#ceramicmug' },
    });

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, done: true }),
    );

    expect(harness.trends.listLatest()[0]).toMatchObject({
      term: '#ceramicmug',
      termKind: 'hashtag',
    });
  });

  it('writes the trend point from the run unique posts', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [redditRecord('r-1'), redditRecord('r-2')],
      }),
    );
    // r-1 is observed again in a later batch: the trend counts unique posts,
    // not the sum of per-batch post counts.
    await harness.service.handleBatch(
      payload({ batchId: 'b2', taskId: started.runId, records: [redditRecord('r-1')], done: true }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run).toMatchObject({ status: 'completed', postCount: 3 });
    expect(run?.postIds).toHaveLength(2);
    expect(harness.trends.listLatest()).toHaveLength(1);
    expect(harness.trends.listLatest()[0]).toMatchObject({ value: 2 });
  });

  it('writes no trend point for a listing run with an unlinked captured post', async () => {
    const harness = createHarness();
    const listing = harness.listings.upsert({
      id: 'listing-a',
      platformId: 'etsy',
      externalId: '111',
      url: 'https://www.etsy.com/listing/111/ceramic-mug',
      title: 'Ceramic Mug A',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await harness.service.startTask({
      platform: 'reddit',
      target: { kind: 'url', url: 'https://www.etsy.com/listing/111/ceramic-mug' },
      depth: 'posts_metrics',
      subject: { type: 'listing', id: listing.id },
    });
    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [redditRecord('r-unlinked')],
        done: true,
      }),
    );

    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'completed',
      postCount: 1,
    });
    expect(harness.trends.listLatest()).toEqual([]);
  });

  it('writes no trend point for a failed empty capture', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, records: [], done: true }),
    );

    expect(harness.runs.findById(started.runId)?.status).toBe('failed');
    expect(harness.trends.listLatest()).toEqual([]);
    expect(countRows(harness.database, 'evidence')).toBe(0);
  });

  it('filters a keyword cohort by the declared run window', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      window: { from: '2026-12-10T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
    });

    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [
          { ...redditRecord('r-inside'), publishedAt: '2026-12-11T10:00:00.000Z' },
          { ...redditRecord('r-outside'), publishedAt: '2026-12-01T10:00:00.000Z' },
        ],
        done: true,
      }),
    );

    const demand = harness.signals
      .listBySubject('keyword', keyword.id)
      .find((signal) => signal.signalType === 'demand');
    expect(demand?.sampleSize).toBe(1);
  });

  it('does not feed comments on an out-of-window post to keyword signals', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      window: { from: '2026-12-10T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
    });
    const negative = 'The seal is weak and it leaks';

    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [
          { ...redditRecord('r-inside'), publishedAt: '2026-12-11T10:00:00.000Z' },
          { ...redditRecord('r-outside'), publishedAt: '2026-12-01T10:00:00.000Z' },
        ],
        comments: ['c1', 'c2', 'c3'].map((externalId) => ({
          ...redditComment(externalId, negative),
          postExternalId: 'r-outside',
        })),
        done: true,
      }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.commentCount).toBe(3);
    // The comments belong to the run but their post is outside the declared
    // window, so the keyword cohort must not use them for a pain point.
    const painPoints = harness.signals
      .listBySubject('keyword', keyword.id)
      .filter((signal) => signal.signalType === 'pain_point');
    expect(painPoints).toEqual([]);
  });

  it('excludes an out-of-window comment when the declared window filters its only post', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      window: { from: '2026-12-10T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
    });
    const negative = 'The seal is weak and it leaks';

    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [{ ...redditRecord('r-outside'), publishedAt: '2026-12-01T10:00:00.000Z' }],
        comments: ['c1', 'c2', 'c3'].map((externalId) => ({
          ...redditComment(externalId, negative),
          postExternalId: 'r-outside',
        })),
        done: true,
      }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run).toMatchObject({ status: 'completed', postCount: 1, commentCount: 3 });
    const painPoints = harness.signals
      .listBySubject('keyword', keyword.id)
      .filter((signal) => signal.signalType === 'pain_point');
    expect(painPoints).toEqual([]);
  });

  it('keeps every captured post for a session without a declared window', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        mode: 'session',
        sessionId: 'session-1',
        taskId: undefined,
        session: { subject: { type: 'keyword', id: keyword.id } },
        records: [
          { ...redditRecord('r-inside'), publishedAt: '2026-12-11T10:00:00.000Z' },
          { ...redditRecord('r-outside'), publishedAt: '2026-12-01T10:00:00.000Z' },
        ],
        done: true,
      }),
    );

    expect(harness.runs.findById('session-1')).toMatchObject({
      status: 'completed',
      windowDeclared: false,
    });
    const demand = harness.signals
      .listBySubject('keyword', keyword.id)
      .find((signal) => signal.signalType === 'demand');
    expect(demand?.sampleSize).toBe(2);
  });

  it('keeps signal and trend counts stable when the done batch is replayed', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));
    const done = payload({ batchId: 'b1', taskId: started.runId, done: true });

    await harness.service.handleBatch(done);
    const signalCount = countRows(harness.database, 'social_signals');
    const trendCount = countRows(harness.database, 'social_trend_points');
    expect(signalCount).toBeGreaterThan(0);
    expect(trendCount).toBe(1);

    const replay = await harness.service.handleBatch(done);

    expect(replay.status).toBe('accepted');
    expect(countRows(harness.database, 'social_signals')).toBe(signalCount);
    expect(countRows(harness.database, 'social_trend_points')).toBe(trendCount);
  });

  it('keeps one trend row when a deterministic point already exists', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    const digest = createHash('sha256')
      .update(`${started.runId}\u0000reddit\u0000ceramic mug`)
      .digest('hex')
      .slice(0, 32);
    harness.trends.upsertPoints([
      {
        id: `social-trend-${digest}`,
        platform: 'reddit',
        provider: 'chrome-extension',
        term: 'ceramic mug',
        termKind: 'keyword',
        observedAt: '2026-12-01T00:00:00.000Z',
        value: 7,
      },
    ]);

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, done: true }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    const trendWarnings = (run?.warnings ?? []).filter(
      (warning): warning is string => typeof warning === 'string',
    );
    expect(trendWarnings.some((warning) => warning.startsWith('trend point skipped'))).toBe(false);
    const points = harness.trends.listLatest();
    expect(points).toHaveLength(1);
    expect(points[0]).toMatchObject({
      id: `social-trend-${digest}`,
      observedAt: '2026-12-01T00:00:00.000Z',
      value: 7,
    });
  });

  it('scopes listing signals to posts linked to the listing', async () => {
    const harness = createHarness();
    const listingA = harness.listings.upsert({
      id: 'listing-a',
      platformId: 'etsy',
      externalId: '111',
      url: 'https://www.etsy.com/listing/111/ceramic-mug',
      title: 'Ceramic Mug A',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    harness.listings.upsert({
      id: 'listing-b',
      platformId: 'etsy',
      externalId: '222',
      url: 'https://www.etsy.com/listing/222/ceramic-mug',
      title: 'Ceramic Mug B',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await harness.service.startTask(
      taskInput({ type: 'listing', id: listingA.id }),
    );
    const linkedA = {
      ...redditRecord('r-a'),
      productLinks: ['https://www.etsy.com/listing/111/ceramic-mug'],
    };
    const linkedB = {
      ...redditRecord('r-b'),
      productLinks: ['https://www.etsy.com/listing/222/ceramic-mug'],
    };
    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, records: [linkedA, linkedB], done: true }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.postCount).toBe(2);

    const postA = harness.posts.findByPlatformExternalId('reddit', 'r-a');
    const postB = harness.posts.findByPlatformExternalId('reddit', 'r-b');
    expect(postA?.evidenceId).toBeDefined();
    expect(postB?.evidenceId).toBeDefined();
    expect(harness.posts.findByIds([postA?.id ?? '', postB?.id ?? ''])).toHaveLength(2);

    const signals = harness.signals.listBySubject('listing', listingA.id);
    expect(signals.length).toBeGreaterThan(0);
    for (const signal of signals) {
      expect(signal.evidenceIds).toEqual([postA?.evidenceId]);
    }
  });

  it('excludes comments on posts not linked to a listing subject', async () => {
    const harness = createHarness();
    const listingA = harness.listings.upsert({
      id: 'listing-a',
      platformId: 'etsy',
      externalId: '111',
      url: 'https://www.etsy.com/listing/111/ceramic-mug',
      title: 'Ceramic Mug A',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    harness.listings.upsert({
      id: 'listing-b',
      platformId: 'etsy',
      externalId: '222',
      url: 'https://www.etsy.com/listing/222/ceramic-mug',
      title: 'Ceramic Mug B',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });

    const started = await harness.service.startTask(
      taskInput({ type: 'listing', id: listingA.id }),
    );
    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [
          {
            ...redditRecord('r-a'),
            productLinks: ['https://www.etsy.com/listing/111/ceramic-mug'],
          },
          {
            ...redditRecord('r-b'),
            productLinks: ['https://www.etsy.com/listing/222/ceramic-mug'],
          },
        ],
      }),
    );
    const negative = 'The seal is weak and it leaks';
    await harness.service.handleBatch(
      payload({
        batchId: 'b2',
        taskId: started.runId,
        records: [],
        comments: ['c1', 'c2', 'c3'].map((externalId) => ({
          ...redditComment(externalId, negative),
          postExternalId: 'r-b',
        })),
      }),
    );
    await harness.service.handleBatch(
      payload({ batchId: 'b3', taskId: started.runId, records: [], done: true }),
    );

    // The comments belong to the run (and its total) but not to listing A,
    // whose subject cohort may only use comments on its linked post.
    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.commentCount).toBe(3);

    const painPoints = harness.signals
      .listBySubject('listing', listingA.id)
      .filter((signal) => signal.signalType === 'pain_point');
    expect(painPoints).toEqual([]);
  });

  it('finalizes a comment-only run whose comments are tombstoned', async () => {
    const harness = createHarness();
    const listing = harness.listings.upsert({
      id: 'listing-a',
      platformId: 'etsy',
      externalId: '111',
      url: 'https://www.etsy.com/listing/111/ceramic-mug',
      title: 'Ceramic Mug A',
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    const post = harness.posts.upsert({
      id: 'stored-post',
      platform: 'reddit',
      externalId: 'r-1',
      kind: 'post',
      url: redditRecord('r-1').url,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    });
    new SocialPostListingRepository(harness.database.db).upsert({
      postId: post.id,
      listingId: listing.id,
      mentionType: 'product_link',
      method: 'url',
      confidence: 1,
    });

    const started = await harness.service.startTask(taskInput({ type: 'listing', id: listing.id }));
    const negative = 'The seal is weak and it leaks';
    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: started.runId,
        records: [],
        comments: ['c1', 'c2', 'c3'].map((externalId) => ({
          ...redditComment(externalId, negative),
          postExternalId: post.externalId,
        })),
      }),
    );
    expect(harness.runs.findById(started.runId)?.commentCount).toBe(3);

    harness.database.sqlite
      .prepare('UPDATE social_comments SET deleted_at = ? WHERE source_run_id = ?')
      .run(NOW, started.runId);

    const ack = await harness.service.handleBatch(
      payload({ batchId: 'b2', taskId: started.runId, records: [], done: true }),
    );

    expect(ack.status).toBe('accepted');
    // The accepted comment count decides success even though the live cohort
    // is empty after tombstoning.
    expect(harness.runs.findById(started.runId)).toMatchObject({
      status: 'completed',
      commentCount: 3,
    });
    const painPoints = harness.signals
      .listBySubject('listing', listing.id)
      .filter((signal) => signal.signalType === 'pain_point');
    expect(painPoints).toEqual([]);
  });

  it('emits a comment pain point for a comment-only capture', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask({
      ...taskInput({ type: 'keyword', id: keyword.id }),
      depth: 'posts_metrics_comments',
    });

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, records: [redditRecord('r-1')] }),
    );
    const commentText = 'The seal is weak and it leaks';
    await harness.service.handleBatch(
      payload({
        batchId: 'b2',
        taskId: started.runId,
        records: [],
        comments: [
          redditComment('c1', commentText),
          redditComment('c2', commentText),
          redditComment('c3', commentText),
        ],
      }),
    );
    await harness.service.handleBatch(
      payload({ batchId: 'b3', taskId: started.runId, records: [], done: true }),
    );

    const run = harness.runs.findById(started.runId);
    expect(run?.status).toBe('completed');
    expect(run?.postCount).toBe(1);
    expect(run?.commentCount).toBe(3);

    const painPoints = harness.signals
      .listBySubject('keyword', keyword.id)
      .filter((signal) => signal.signalType === 'pain_point');
    expect(painPoints).toHaveLength(1);
    expect(painPoints[0]?.platform).toBe('reddit');
    expect(painPoints[0]?.sampleSize).toBe(3);
    expect(painPoints[0]?.evidenceIds).toHaveLength(3);
  });

  it('emits a pain point when a comments-only keyword run targets an earlier post', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');

    // The post is stored by an earlier run; the second run captures only
    // comments on it and has no declared window.
    const first = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));
    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: first.runId, records: [redditRecord('r-1')], done: true }),
    );
    expect(harness.runs.findById(first.runId)?.status).toBe('completed');

    const second = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));
    const negative = 'The seal is weak and it leaks';
    await harness.service.handleBatch(
      payload({
        batchId: 'b1',
        taskId: second.runId,
        records: [],
        comments: ['c1', 'c2', 'c3'].map((externalId) => redditComment(externalId, negative)),
        done: true,
      }),
    );

    expect(harness.runs.findById(second.runId)).toMatchObject({
      status: 'completed',
      postCount: 0,
      commentCount: 3,
    });
    const painPoints = harness.signals
      .listBySubject('keyword', keyword.id)
      .filter((signal) => signal.signalType === 'pain_point');
    expect(painPoints).toHaveLength(1);
    expect(painPoints[0]?.sampleSize).toBe(3);
    expect(painPoints[0]?.evidenceIds).toHaveLength(3);
  });

  it('keeps signals platform-scoped when the capture platform is known', async () => {
    const harness = createHarness();
    const keyword = harness.keywords.ensureKeyword('ceramic mugs');
    const started = await harness.service.startTask(taskInput({ type: 'keyword', id: keyword.id }));

    await harness.service.handleBatch(
      payload({ batchId: 'b1', taskId: started.runId, done: true }),
    );

    const signals = harness.signals.listBySubject('keyword', keyword.id);
    expect(signals.every((signal) => signal.platform === 'reddit')).toBe(true);
  });
});

describe('createCoreContainer social capture wiring', () => {
  it('sweeps stale sessions at startup', () => {
    const database = testDatabase();
    new SocialIngestRunRepository(database.db).create({
      id: 'session-stale',
      kind: 'user-assisted',
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      mode: 'session',
      platforms: ['reddit'],
      status: 'running',
      startedAt: '2026-12-12T10:00:00.000Z',
      createdAt: '2026-12-12T10:00:00.000Z',
    });

    const container = createCoreContainer({ database, now: () => new Date(NOW) });
    try {
      expect(container.repositories.socialIngestRuns.findById('session-stale')).toMatchObject({
        status: 'partial',
        completedAt: NOW,
      });
    } finally {
      container.close();
    }
  });

  it('exposes the capture service, niche repository and exact-URL linking', async () => {
    const database = testDatabase();
    let counter = 0;
    const container = createCoreContainer({
      database,
      now: () => new Date(NOW),
      createId: () => `container-run-${++counter}`,
    });

    try {
      expect(container.socialCaptureService).toBeInstanceOf(SocialCaptureService);
      expect(container.repositories.niches).toBeInstanceOf(NicheRepository);

      const keyword = container.repositories.keywords.ensureKeyword('ceramic mugs');
      await expect(
        container.socialCaptureService.startTask({
          platform: 'reddit',
          target: { kind: 'search', query: 'ceramic mugs' },
          depth: 'posts_metrics',
          subject: { type: 'keyword', id: keyword.id },
        }),
      ).rejects.toThrow(/extension is not connected/i);

      container.repositories.listings.upsert({
        id: 'container-listing',
        platformId: 'etsy',
        externalId: '999',
        url: 'https://www.etsy.com/listing/999/mug',
        title: 'Mug',
        firstSeenAt: NOW,
        lastSeenAt: NOW,
      });

      const ack = await container.socialCaptureService.handleBatch({
        batchId: 'batch-1',
        sessionId: 'session-container',
        platform: 'reddit',
        mode: 'session',
        batchIndex: 0,
        records: [
          {
            ...redditRecord('r-container'),
            productLinks: ['https://www.etsy.com/listing/999/mug'],
          },
        ],
        done: false,
        warnings: [],
        capturedAt: NOW,
        session: { subject: { type: 'keyword', id: keyword.id } },
      });
      expect(ack.status).toBe('accepted');

      const links = container.repositories.socialPostListings.listByListing('container-listing');
      expect(links).toHaveLength(1);
    } finally {
      container.close();
    }
  });
});
