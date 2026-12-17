import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CoreContainer } from '@openscout/core/container';
import { EventBus } from '@openscout/core';
import {
  QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE,
  QUICK_COLLECT_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
  SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
  SocialCaptureBatchPayloadSchema,
  SocialCaptureTaskSchema,
  type CollectResultPayload,
  type MessageEnvelope,
  type SocialCaptureRecord,
  type SocialCaptureRunSummary,
} from '@openscout/contracts';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { ExtensionGateway } from '../../src/ws/gateway';
import { PairingManager } from '../../src/channel/pairing.ts';
import type { ChannelServer } from '../../src/ws/server.ts';
import { ChannelStateStore } from '../../src/channel/state-store.ts';
import type { AppPaths } from '../../src/app-paths';
import {
  createDesktopContainer,
  DesktopContainer,
  sendToChannel,
} from '../../src/services/container';

// `app-paths` imports Electron; the container itself is Electron-free.
vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/pi-container-test' },
}));

const NOW = '2026-12-07T00:00:00.000Z';
const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';
const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';

const APP_PATHS: AppPaths = {
  userData: '/tmp/pi-container-test',
  database: '/tmp/pi-container-test/database',
  files: '/tmp/pi-container-test/files',
  images: '/tmp/pi-container-test/files/images',
  exports: '/tmp/pi-container-test/files/exports',
  reports: '/tmp/pi-container-test/files/reports',
  attachments: '/tmp/pi-container-test/files/attachments',
  logs: '/tmp/pi-container-test/logs',
  cache: '/tmp/pi-container-test/cache',
  skills: '/tmp/pi-container-test/skills',
};

interface CollectionStub {
  handleResult: ReturnType<typeof vi.fn>;
  handleCompleted: ReturnType<typeof vi.fn>;
  handleFailed: ReturnType<typeof vi.fn>;
  handleFailure: ReturnType<typeof vi.fn>;
  handleIngestionFailure: ReturnType<typeof vi.fn>;
  ingestQuickCollect: ReturnType<typeof vi.fn>;
  scheduleQuickAdd: ReturnType<typeof vi.fn>;
  ingestSessionBatch: ReturnType<typeof vi.fn>;
  whenAllIdle: ReturnType<typeof vi.fn>;
  retryWaitingTasks: ReturnType<typeof vi.fn>;
  requeueRetryTasks: ReturnType<typeof vi.fn>;
  replayUnprocessedChunks: ReturnType<typeof vi.fn>;
  recoverInterruptedTasks: ReturnType<typeof vi.fn>;
}

interface Harness {
  container: DesktopContainer;
  gateway: ExtensionGateway;
  collection: CollectionStub;
  order: string[];
}

function createHarness(
  options: { channelPort?: number; appVersion?: string; pairing?: PairingManager } = {},
): Harness {
  const order: string[] = [];
  const events = new EventBus();
  const collection: CollectionStub = {
    handleResult: vi.fn(async () => {
      order.push('ingest');
    }),
    handleCompleted: vi.fn(),
    handleFailed: vi.fn(),
    handleFailure: vi.fn(),
    handleIngestionFailure: vi.fn(async () => undefined),
    ingestQuickCollect: vi.fn(async () => ({ status: 'accepted', taskId: QUICK_ID })),
    scheduleQuickAdd: vi.fn(async () => ({ status: 'accepted', taskId: QUICK_ID })),
    ingestSessionBatch: vi.fn(async () => ({ status: 'accepted' })),
    whenAllIdle: vi.fn(async () => {
      order.push('idle');
    }),
    retryWaitingTasks: vi.fn(async () => []),
    requeueRetryTasks: vi.fn(async () => []),
    replayUnprocessedChunks: vi.fn(async () => undefined),
    recoverInterruptedTasks: vi.fn(() => []),
  };

  const core = {
    events,
    collectionService: collection,
    close: vi.fn(() => {
      order.push('close');
    }),
  } as unknown as CoreContainer;

  const gateway = new ExtensionGateway({
    send: () => undefined,
    acceptTimeoutMs: 1_000,
    now: () => new Date(NOW),
  });
  const container = new DesktopContainer(APP_PATHS, core, gateway, options);
  return { container, gateway, collection, order };
}

function envelope(type: string, payload: Record<string, unknown>): MessageEnvelope {
  return {
    id: `msg-${type}-${Math.random().toString(16).slice(2)}`,
    version: '1',
    type,
    timestamp: NOW,
    source: 'extension',
    target: 'desktop',
    payload,
  };
}

function resultPayload(taskId: string): CollectResultPayload {
  return {
    taskId,
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    records: [{ externalId: '123', title: 'Wall art' }],
    extractedAt: NOW,
    pageIndex: 0,
    chunkIndex: 0,
    totalChunks: 1,
    warnings: [],
  };
}

function quickEnvelope(overrides: Record<string, unknown> = {}): MessageEnvelope {
  return envelope(QUICK_COLLECT_ENVELOPE_TYPE, {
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
        images: [],
      },
    ],
    extractedAt: NOW,
    warnings: [],
    completeness: 0.9,
    ...overrides,
  });
}

function quickRequestEnvelope(overrides: Record<string, unknown> = {}): MessageEnvelope {
  return envelope(QUICK_CAPTURE_REQUEST_ENVELOPE_TYPE, {
    quickId: QUICK_ID,
    platform: 'etsy',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    targetKind: 'listing',
    title: 'Wall art',
    ...overrides,
  });
}

function sessionEnvelope(overrides: Record<string, unknown> = {}): MessageEnvelope {
  return envelope('collect.session', {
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

function openSocket(port: number): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
      origin: `chrome-extension://${'a'.repeat(32)}`,
    });
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function nextMessage(socket: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    socket.once('message', (data) => {
      const text =
        data instanceof ArrayBuffer ? new TextDecoder().decode(data) : data.toString('utf8');
      resolve(JSON.parse(text) as Record<string, unknown>);
    });
  });
}

function socialRecord(externalId = 'r-1'): SocialCaptureRecord {
  const url = `https://www.reddit.com/r/ceramics/comments/${externalId}/mug/`;
  return {
    schemaVersion: 1,
    captureId: `capture-${externalId}`,
    platform: 'reddit',
    externalId,
    kind: 'post',
    url,
    title: 'Stoneware mug',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: url,
      capturedAt: NOW,
    },
  };
}

function socialBatchEnvelope(taskId: string, batchId = 'social-batch-1'): MessageEnvelope {
  return {
    id: `msg-${batchId}`,
    version: '1',
    type: SOCIAL_CAPTURE_BATCH_ENVELOPE_TYPE,
    timestamp: NOW,
    source: 'extension',
    target: 'desktop',
    correlationId: taskId,
    payload: {
      batchId,
      taskId,
      platform: 'reddit',
      mode: 'task',
      batchIndex: 0,
      records: [socialRecord()],
      done: false,
      warnings: [],
      capturedAt: NOW,
    },
  };
}

let harness: Harness;

beforeEach(() => {
  harness = createHarness();
});

describe('DesktopContainer', () => {
  it('persists a chunk before settling the gateway task', async () => {
    let release: () => void = () => undefined;
    const ingestionGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.collection.handleResult.mockImplementation(async () => {
      harness.order.push('ingest:start');
      await ingestionGate;
      harness.order.push('ingest:end');
    });

    const taskId = 'research-1::etsy';
    const pending = harness.gateway.sendTask({
      taskId,
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wall+art',
    });
    await harness.container.handleEnvelope(envelope('task.accepted', { taskId }));

    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    const routing = harness.container.handleEnvelope(
      envelope('collect.result', { ...resultPayload(taskId) }),
    );
    await Promise.resolve();
    await Promise.resolve();

    expect(harness.order).toContain('ingest:start');
    expect(settled).toBe(false);

    release();
    await routing;
    await pending;

    expect(harness.order).toEqual(['ingest:start', 'ingest:end']);
    expect(harness.gateway.pendingCount).toBe(0);
  });

  it('settles an ingestion failure as task.failed instead of counting the chunk', async () => {
    harness.collection.handleResult.mockRejectedValue(new Error('pipeline exploded'));

    const taskId = 'research-1::etsy';
    const pending = harness.gateway.sendTask({
      taskId,
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wall+art',
    });
    await harness.container.handleEnvelope(envelope('task.accepted', { taskId }));

    await harness.container.handleEnvelope(
      envelope('collect.result', { ...resultPayload(taskId) }),
    );

    await expect(pending).rejects.toMatchObject({ code: 'EXTRACTION_FAILED' });
    expect(harness.collection.handleIngestionFailure).toHaveBeenCalledWith(
      taskId,
      expect.any(Error),
    );
    expect(harness.collection.handleFailed).not.toHaveBeenCalled();
    expect(harness.order).not.toContain('ingest:end');
  });

  it('acknowledges a committed result chunk after gateway routing', async () => {
    const ackResult = vi.spyOn(harness.gateway, 'ackResult');
    const taskId = 'research-1::etsy';

    await harness.container.handleEnvelope(
      envelope('collect.result', { ...resultPayload(taskId), pageIndex: 2, chunkIndex: 3 }),
    );

    expect(ackResult).toHaveBeenCalledWith({ taskId, pageIndex: 2, chunkIndex: 3 });
    expect(harness.order).toContain('ingest');
  });

  it('still acks a replayed chunk that was already processed', async () => {
    harness.collection.handleResult.mockResolvedValue(undefined);
    const ackResult = vi.spyOn(harness.gateway, 'ackResult');
    const taskId = 'research-1::etsy';

    await harness.container.handleEnvelope(
      envelope('collect.result', { ...resultPayload(taskId) }),
    );

    expect(ackResult).toHaveBeenCalledTimes(1);
  });

  it('does not fail ingestion when ack delivery rejects', async () => {
    vi.spyOn(harness.gateway, 'ackResult').mockRejectedValueOnce(new Error('socket closed'));
    const taskId = 'research-1::etsy';

    await expect(
      harness.container.handleEnvelope(envelope('collect.result', { ...resultPayload(taskId) })),
    ).resolves.toBeUndefined();
    expect(harness.collection.handleIngestionFailure).not.toHaveBeenCalled();
  });

  it('routes structured task.failed events through handleFailure', async () => {
    const failure = {
      code: 'CAPTCHA',
      kind: 'needs_user' as const,
      message: 'Solve the captcha',
      stage: 'collection',
      retryable: false,
      attempt: 1,
      platform: 'etsy',
    };

    await harness.container.handleEnvelope(
      envelope('task.failed', {
        taskId: 'research-1::etsy',
        error: 'Solve the captcha',
        errorCode: 'CAPTCHA',
        failure,
      }),
    );

    expect(harness.collection.handleFailure).toHaveBeenCalledWith('research-1::etsy', failure);
    expect(harness.collection.handleFailed).not.toHaveBeenCalled();
  });

  it('falls back to handleFailed for legacy task.failed events', async () => {
    await harness.container.handleEnvelope(
      envelope('task.failed', {
        taskId: 'research-1::etsy',
        error: 'Extraction failed',
        errorCode: 'EXTRACTION_FAILED',
      }),
    );

    expect(harness.collection.handleFailed).toHaveBeenCalledWith(
      'research-1::etsy',
      'Extraction failed',
      'EXTRACTION_FAILED',
    );
    expect(harness.collection.handleFailure).not.toHaveBeenCalled();
  });

  it('settles pending gateway work when ingestion fails without a task id', async () => {
    harness.collection.handleResult.mockRejectedValue(new Error('invalid payload'));

    const taskId = 'research-1::etsy';
    const pending = harness.gateway.sendTask({
      taskId,
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wall+art',
    });
    await harness.container.handleEnvelope(envelope('task.accepted', { taskId }));

    await harness.container.handleEnvelope(envelope('collect.result', {}));

    await expect(pending).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED' });
    expect(harness.gateway.pendingCount).toBe(0);
  });

  it('retries waiting tasks on the first envelope of a connection', async () => {
    await harness.container.handleEnvelope(
      envelope('task.progress', { taskId: 'missing', progress: 0 }),
    );

    expect(harness.collection.retryWaitingTasks).toHaveBeenCalledTimes(1);

    await harness.container.handleEnvelope(
      envelope('task.progress', { taskId: 'missing', progress: 0 }),
    );
    expect(harness.collection.retryWaitingTasks).toHaveBeenCalledTimes(1);
  });

  it('waits for in-flight dispatch before closing the database', async () => {
    await harness.container.stop();

    expect(harness.collection.whenAllIdle).toHaveBeenCalledTimes(1);
    expect(harness.order).toEqual(['idle', 'close']);
  });

  it('starts the channel server on an ephemeral port and reports unpaired status', async () => {
    const local = createHarness({ channelPort: 0, appVersion: '0.1.0' });
    await local.container.start();
    try {
      const response = await fetch(`http://127.0.0.1:${local.container.channelStatus.port}/health`);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        service: 'openscout',
        auth: 'unpaired',
      });
      expect(local.container.channelStatus).toMatchObject({ connected: false });
      expect(local.container.pairing.status()).toMatchObject({ auth: 'unpaired' });
    } finally {
      await local.container.stop();
    }
  });

  it('runs crash recovery, retry requeue and chunk replay on startup', async () => {
    const local = createHarness({ channelPort: 0, appVersion: '0.1.0' });
    await local.container.start();
    try {
      expect(local.collection.recoverInterruptedTasks).toHaveBeenCalledTimes(1);
      expect(local.collection.requeueRetryTasks).toHaveBeenCalledTimes(1);
      expect(local.collection.replayUnprocessedChunks).toHaveBeenCalledTimes(1);
    } finally {
      await local.container.stop();
    }
  });

  it('treats a send with no connected socket as a retryable BROWSER_DISCONNECTED', () => {
    expect(() => sendToChannel(undefined, envelope('collect.task', {}))).toThrow(
      expect.objectContaining({ code: 'BROWSER_DISCONNECTED', retryable: true }),
    );

    const disconnectedServer = { send: () => 0 } as unknown as ChannelServer;
    expect(() => sendToChannel(disconnectedServer, envelope('collect.task', {}))).toThrow(
      expect.objectContaining({ code: 'BROWSER_DISCONNECTED', retryable: true }),
    );
  });

  it('revokes the pairing and disconnects the live socket', async () => {
    const local = createHarness({ channelPort: 0, appVersion: '0.1.0' });
    await local.container.start();
    try {
      const revokeSpy = vi.spyOn(local.container, 'disconnectChannel');
      await expect(local.container.revokePairing()).resolves.toBe(false);
      expect(revokeSpy).toHaveBeenCalledWith(4004, 'Revoked');
    } finally {
      await local.container.stop();
    }
  });

  describe('quick add', () => {
    it('routes legacy quick add envelopes to the quick ingestion path', async () => {
      await harness.container.handleEnvelope(quickEnvelope());

      expect(harness.collection.ingestQuickCollect).toHaveBeenCalledTimes(1);
      expect(harness.collection.ingestQuickCollect).toHaveBeenCalledWith(
        expect.objectContaining({ quickId: QUICK_ID, platform: 'etsy' }),
      );
      expect(harness.collection.scheduleQuickAdd).not.toHaveBeenCalled();
      expect(harness.collection.handleResult).not.toHaveBeenCalled();
    });

    it('routes quick capture requests to desktop scheduling', async () => {
      await harness.container.handleEnvelope(quickRequestEnvelope());

      expect(harness.collection.scheduleQuickAdd).toHaveBeenCalledTimes(1);
      expect(harness.collection.scheduleQuickAdd).toHaveBeenCalledWith(
        expect.objectContaining({
          quickId: QUICK_ID,
          platform: 'etsy',
          url: 'https://www.etsy.com/listing/123',
          pageUrl: 'https://www.etsy.com/listing/123',
          targetKind: 'listing',
          title: 'Wall art',
        }),
      );
      expect(harness.collection.ingestQuickCollect).not.toHaveBeenCalled();
      expect(harness.collection.handleResult).not.toHaveBeenCalled();
    });

    it('rejects an invalid quick add without ingesting', async () => {
      await harness.container.handleEnvelope(quickEnvelope({ platform: 'walmart' }));

      expect(harness.collection.ingestQuickCollect).not.toHaveBeenCalled();
      expect(harness.collection.scheduleQuickAdd).not.toHaveBeenCalled();
    });

    it('rejects an invalid quick capture request without scheduling', async () => {
      await harness.container.handleEnvelope(quickRequestEnvelope({ platform: 'walmart' }));

      expect(harness.collection.scheduleQuickAdd).not.toHaveBeenCalled();
      expect(harness.collection.ingestQuickCollect).not.toHaveBeenCalled();
    });

    it('keeps the quota window across envelopes', async () => {
      for (let index = 0; index < 60; index += 1) {
        await harness.container.handleEnvelope(quickEnvelope());
      }
      expect(harness.collection.ingestQuickCollect).toHaveBeenCalledTimes(60);

      await harness.container.handleEnvelope(quickEnvelope());
      expect(harness.collection.ingestQuickCollect).toHaveBeenCalledTimes(60);
    });

    it('shares the quota window between legacy payloads and capture requests', async () => {
      for (let index = 0; index < 30; index += 1) {
        await harness.container.handleEnvelope(quickEnvelope());
        await harness.container.handleEnvelope(quickRequestEnvelope());
      }
      expect(harness.collection.ingestQuickCollect).toHaveBeenCalledTimes(30);
      expect(harness.collection.scheduleQuickAdd).toHaveBeenCalledTimes(30);

      await harness.container.handleEnvelope(quickRequestEnvelope());
      expect(harness.collection.scheduleQuickAdd).toHaveBeenCalledTimes(30);
    });

    it('sends a collect.quick.ack to the paired extension', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'pi-container-quick-'));
      const pairing = new PairingManager({
        store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
        createToken: () => 'q'.repeat(64),
      });
      await pairing.load();
      const local = createHarness({ channelPort: 0, pairing });
      await local.container.start();
      const socket = await openSocket(local.container.channelStatus.port);
      try {
        const pairingFrame = nextMessage(socket);
        socket.send(
          JSON.stringify({
            type: 'channel.hello',
            protocolVersion: 1,
            extensionVersion: '0.1.0',
          }),
        );
        await expect(pairingFrame).resolves.toMatchObject({ type: 'channel.pairing' });

        const pending = pairing.pendingRequest;
        expect(pending).toBeDefined();
        await pairing.respondToPairing(pending!.requestId, true);
        await expect(nextMessage(socket)).resolves.toMatchObject({ type: 'channel.paired' });

        let ack = nextMessage(socket);
        socket.send(JSON.stringify(quickRequestEnvelope()));
        await expect(ack).resolves.toMatchObject({
          type: 'collect.quick.ack',
          source: 'desktop',
          target: 'extension',
          correlationId: QUICK_ID,
          payload: { quickId: QUICK_ID, status: 'accepted', retryable: false },
        });
        expect(local.collection.scheduleQuickAdd).toHaveBeenCalledTimes(1);

        local.collection.scheduleQuickAdd.mockResolvedValueOnce({
          status: 'already_completed',
          taskId: QUICK_ID,
        });
        ack = nextMessage(socket);
        socket.send(JSON.stringify(quickRequestEnvelope()));
        await expect(ack).resolves.toMatchObject({
          type: 'collect.quick.ack',
          payload: { quickId: QUICK_ID, status: 'accepted', retryable: false },
        });
        expect(local.collection.scheduleQuickAdd).toHaveBeenCalledTimes(2);

        ack = nextMessage(socket);
        socket.send(JSON.stringify(quickEnvelope()));
        await expect(ack).resolves.toMatchObject({
          type: 'collect.quick.ack',
          correlationId: QUICK_ID,
          payload: { quickId: QUICK_ID, status: 'accepted', retryable: false },
        });
        expect(local.collection.ingestQuickCollect).toHaveBeenCalledTimes(1);
      } finally {
        socket.close();
        await local.container.stop();
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  describe('capture session', () => {
    it('routes session batches to the session ingestion path', async () => {
      await harness.container.handleEnvelope(sessionEnvelope());

      expect(harness.collection.ingestSessionBatch).toHaveBeenCalledTimes(1);
      expect(harness.collection.ingestSessionBatch).toHaveBeenCalledWith(
        expect.objectContaining({ sessionId: SESSION_ID, platform: 'etsy', batchIndex: 0 }),
      );
      expect(harness.collection.handleResult).not.toHaveBeenCalled();
    });

    it('rejects an invalid session batch without ingesting', async () => {
      await harness.container.handleEnvelope(sessionEnvelope({ platform: 'walmart' }));

      expect(harness.collection.ingestSessionBatch).not.toHaveBeenCalled();
    });

    it('advertises session capture and acks a batch to the paired extension', async () => {
      const root = await mkdtemp(path.join(tmpdir(), 'pi-container-session-'));
      const pairing = new PairingManager({
        store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
        createToken: () => 's'.repeat(64),
      });
      await pairing.load();
      const local = createHarness({ channelPort: 0, pairing });
      await local.container.start();
      const socket = await openSocket(local.container.channelStatus.port);
      try {
        const pairingFrame = nextMessage(socket);
        socket.send(
          JSON.stringify({
            type: 'channel.hello',
            protocolVersion: 1,
            extensionVersion: '0.1.0',
          }),
        );
        await expect(pairingFrame).resolves.toMatchObject({ type: 'channel.pairing' });

        const pending = pairing.pendingRequest;
        expect(pending).toBeDefined();
        await pairing.respondToPairing(pending!.requestId, true);
        await expect(nextMessage(socket)).resolves.toMatchObject({
          type: 'channel.paired',
          features: ['collect.quick', 'collect.session'],
        });

        const ack = nextMessage(socket);
        socket.send(JSON.stringify(sessionEnvelope({ batchIndex: 2, done: true, records: [] })));
        await expect(ack).resolves.toMatchObject({
          type: 'collect.session.ack',
          source: 'desktop',
          target: 'extension',
          correlationId: SESSION_ID,
          payload: {
            sessionId: SESSION_ID,
            batchIndex: 2,
            status: 'accepted',
            retryable: false,
          },
        });
        expect(local.collection.ingestSessionBatch).toHaveBeenCalledTimes(1);
      } finally {
        socket.close();
        await local.container.stop();
        await rm(root, { recursive: true, force: true });
      }
    });
  });

  describe('social capture', () => {
    let container: DesktopContainer | undefined;
    let socket: WebSocket | undefined;
    let root = '';

    beforeAll(async () => {
      root = await mkdtemp(path.join(tmpdir(), 'pi-container-social-'));
      const pairing = new PairingManager({
        store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
        createToken: () => 'c'.repeat(64),
      });
      await pairing.load();
      container = createDesktopContainer({
        appPaths: APP_PATHS,
        databasePath: ':memory:',
        runMigrations: true,
        channelPort: 0,
        pairing,
        appVersion: '0.1.0',
        now: () => new Date(NOW),
      });
      await container.start();

      socket = await openSocket(container.channelStatus.port);
      const pairingFrame = nextMessage(socket);
      socket.send(
        JSON.stringify({
          type: 'channel.hello',
          protocolVersion: 1,
          extensionVersion: '0.1.0',
        }),
      );
      await expect(pairingFrame).resolves.toMatchObject({ type: 'channel.pairing' });

      const pending = container.pairing.pendingRequest;
      expect(pending).toBeDefined();
      await container.pairing.respondToPairing(pending!.requestId, true);
      await expect(nextMessage(socket)).resolves.toMatchObject({ type: 'channel.paired' });
    }, 30_000);

    afterAll(async () => {
      socket?.close();
      await container?.stop();
      if (root.length > 0) {
        await rm(root, { recursive: true, force: true });
      }
    });

    async function startCapture(): Promise<SocialCaptureRunSummary> {
      const box = container!;
      const keyword = box.core.repositories.keywords.ensureKeyword('ceramic mug');
      const taskMessage = nextMessage(socket!);
      const summary = await box.socialCapture.start({
        platform: 'reddit',
        target: { kind: 'search', query: 'ceramic mug' },
        depth: 'posts_metrics_comments',
        subject: { type: 'keyword', id: keyword.id },
      });

      const envelope = await taskMessage;
      expect(envelope).toMatchObject({
        type: SOCIAL_CAPTURE_TASK_ENVELOPE_TYPE,
        version: '1',
        source: 'desktop',
        target: 'extension',
        correlationId: summary.id,
      });
      // The channel receives exactly the validated contract payload, including
      // the caps the service applied from the design defaults.
      const task = SocialCaptureTaskSchema.parse(envelope.payload);
      expect(task).toMatchObject({
        taskId: summary.id,
        platform: 'reddit',
        target: { kind: 'search', query: 'ceramic mug' },
        depth: 'posts_metrics_comments',
        maxItems: 100,
        maxPages: 5,
        maxDetailPosts: 10,
        maxCommentsPerPost: 100,
        maxComments: 500,
      });
      expect(task.subject).toEqual({ type: 'keyword', id: keyword.id });
      return summary;
    }

    it('exposes the social capture gateway with run helpers', () => {
      const capture = container!.socialCapture;
      expect(capture).toBeDefined();
      expect(typeof capture.start).toBe('function');
      expect(typeof capture.startTask).toBe('function');
      expect(typeof capture.cancel).toBe('function');
      expect(typeof capture.getRun).toBe('function');
      expect(typeof capture.runSummary).toBe('function');
      expect(typeof capture.listRuns).toBe('function');
      expect(typeof capture.handleEnvelope).toBe('function');
      expect(typeof capture.dispose).toBe('function');
    });

    it('starts a capture and sends a validated social.capture.task envelope', async () => {
      const summary = await startCapture();
      expect(summary).toMatchObject({
        platform: 'reddit',
        mode: 'task',
        status: 'pending',
        postCount: 0,
        commentCount: 0,
      });
      expect(container!.socialCapture.getRun(summary.id)).toEqual(summary);
      expect(container!.socialCapture.runSummary(summary.id)).toEqual(summary);

      const list = container!.socialCapture.listRuns({ limit: 5 });
      expect(list.truncated).toBe(false);
      expect(list.runs).toContainEqual(summary);
    });

    it('routes a social batch envelope into the capture gateway', async () => {
      const box = container!;
      const summary = await startCapture();
      const updates: { channel: string; payload: unknown }[] = [];
      const unsubscribe = box.events.onAny((channel, payload) => {
        updates.push({ channel, payload });
      });

      try {
        const batch = socialBatchEnvelope(summary.id);
        expect(SocialCaptureBatchPayloadSchema.safeParse(batch.payload).success).toBe(true);

        const ack = nextMessage(socket!);
        socket!.send(JSON.stringify(batch));
        await expect(ack).resolves.toMatchObject({
          type: 'social.capture.ack',
          source: 'desktop',
          target: 'extension',
          correlationId: 'social-batch-1',
          payload: {
            batchId: 'social-batch-1',
            status: 'accepted',
            retryable: false,
          },
        });

        const run = box.core.repositories.socialIngestRuns.findById(summary.id);
        expect(run?.postCount).toBe(1);
        const update = updates.find((entry) => entry.channel === 'social.capture.updated');
        expect(update?.payload).toMatchObject({ id: summary.id, postCount: 1 });
      } finally {
        unsubscribe();
      }
    });

    it('sends a social.capture.cancel envelope when a task is cancelled', async () => {
      const summary = await startCapture();
      const cancelMessage = nextMessage(socket!);
      const cancelled = await container!.socialCapture.cancel(summary.id);

      await expect(cancelMessage).resolves.toMatchObject({
        type: SOCIAL_CAPTURE_CANCEL_ENVELOPE_TYPE,
        version: '1',
        source: 'desktop',
        target: 'extension',
        correlationId: summary.id,
        payload: { taskId: summary.id },
      });
      expect(cancelled.status).toBe('cancelled');
    });
  });
});
