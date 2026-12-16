import type { MessageEnvelope, SessionCollectPayload } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it, vi } from 'vitest';
import { taskDefaults } from './src/runtime/task/model.ts';

import { defaultPlatformStatusTable } from './src/platforms/status.ts';
import { CheckpointStore } from './src/host/storage/checkpoint-store.ts';
import type { TaskRecord } from './src/host/storage/db.ts';
import { ResultStore } from './src/host/storage/result-store.ts';
import { TaskStore } from './src/host/storage/task-store.ts';
import type { ChannelClient, ChannelClientStatus } from './messaging/channel-client';
import { OutboundMessenger } from './messaging/outbound';
import { INTERNAL_MESSAGE_TYPE, type ExtensionState } from './messaging/internal';
import { toPageResult } from './src/runtime/task/page-runtime.ts';
import { TaskDispatcher, type ExtractPageInput } from './src/runtime/task/dispatcher.ts';
import {
  canSendSessionEnvelopes,
  collectionTabPolicy,
  decideCollectTaskGate,
  deliverSessionPayload,
  ExtensionRuntime,
  TASK_HEARTBEAT_INTERVAL_MS,
  pacingFailureCode,
  shouldRejectCollectionTask,
  shouldReplayResults,
  shouldReplayTerminalTask,
  shouldSendTaskEnvelope,
} from './entrypoints/background';

vi.mock('wxt/browser', () => {
  const noop = (): void => undefined;
  return {
    browser: {
      storage: {
        local: {
          get: async () => ({}),
          set: async () => undefined,
          remove: async () => undefined,
        },
      },
      runtime: {
        id: 'test-extension',
        lastError: undefined,
        getManifest: () => ({ version: '0.0.0' }),
        sendMessage: async () => undefined,
        onMessage: { addListener: noop, removeListener: noop },
        onInstalled: { addListener: noop },
        onStartup: { addListener: noop },
      },
      alarms: {
        create: noop,
        clear: noop,
        onAlarm: { addListener: noop, removeListener: noop },
      },
      tabs: {
        query: async () => [],
        get: async (tabId: number) => ({ id: tabId, url: '' }),
        sendMessage: async () => undefined,
        update: async () => undefined,
        remove: async () => undefined,
        create: async () => ({ id: 1 }),
        onRemoved: { addListener: noop },
      },
      contextMenus: {
        create: noop,
        removeAll: noop,
        update: noop,
        onClicked: { addListener: noop },
      },
      action: {
        setBadgeText: async () => undefined,
        setBadgeBackgroundColor: async () => undefined,
      },
    },
  };
});

describe('pacingFailureCode', () => {
  it('maps adapter captcha and challenge reasons to CAPTCHA', () => {
    const captcha = new AppError('EXTRACTION_FAILED', 'Etsy returned a blocked page', {
      retryable: true,
      context: { platform: 'etsy', reason: 'captcha' },
    });
    const challenge = new AppError('EXTRACTION_FAILED', 'Etsy returned an interstitial', {
      retryable: true,
      context: { platform: 'etsy', reason: 'challenge' },
    });

    expect(pacingFailureCode(captcha)).toBe('CAPTCHA');
    expect(pacingFailureCode(challenge)).toBe('CAPTCHA');
  });

  it('maps access-denied and forbidden reasons to FORBIDDEN', () => {
    expect(
      pacingFailureCode(
        new AppError('EXTRACTION_FAILED', 'Etsy returned 403', {
          context: { reason: 'access_denied' },
        }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      pacingFailureCode(
        new AppError('EXTRACTION_FAILED', 'Temu page is blocked', {
          context: { reason: 'forbidden' },
        }),
      ),
    ).toBe('FORBIDDEN');
  });

  it('maps rate-limit reasons to RATE_LIMITED', () => {
    expect(
      pacingFailureCode(
        new AppError('EXTRACTION_FAILED', 'Amazon is rate limiting', {
          context: { reason: 'rate_limited' },
        }),
      ),
    ).toBe('RATE_LIMITED');
  });

  it('keeps a content-script CAPTCHA failure on the pacing path', () => {
    const input = {
      taskId: 'task-amazon-block',
      platform: 'amazon',
      action: 'search',
      url: 'https://www.amazon.com/s?k=ceramic+mug',
      pageIndex: 0,
    } as ExtractPageInput;
    let error: unknown;
    try {
      toPageResult(
        {
          ok: false,
          errorCode: 'CAPTCHA',
          message: 'Amazon requires human verification',
          retryable: false,
          reason: 'captcha',
          pageUrl: input.url,
          result: {
            data: [],
            records: [],
            warnings: [],
            sourceUrl: input.url,
            extractedAt: '2026-12-13T00:00:00.000Z',
            completeness: 0,
          },
        },
        input,
      );
    } catch (value) {
      error = value;
    }

    expect(error).toMatchObject({ code: 'CAPTCHA', retryable: false });
    expect(pacingFailureCode(error)).toBe('CAPTCHA');
  });

  it('preserves explicit pacing codes over the page reason', () => {
    expect(
      pacingFailureCode({
        code: 'RATE_LIMITED',
        context: { reason: 'access_denied' },
      }),
    ).toBe('RATE_LIMITED');
    expect(pacingFailureCode({ code: 'CAPTCHA' })).toBe('CAPTCHA');
  });

  it('preserves a non-pacing code and returns empty when no code exists', () => {
    expect(pacingFailureCode({ code: 'AUTH_STATE_MISMATCH' })).toBe('AUTH_STATE_MISMATCH');
    expect(pacingFailureCode(new Error('plain failure'))).toBe('');
    expect(pacingFailureCode(undefined)).toBe('');
  });
});

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    ...taskDefaults(),
    taskId: 'task-1',
    status: 'completed',
    recordsCollected: 1,
    updatedAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

describe('localOnly envelope isolation', () => {
  it('suppresses every desktop task envelope for local scheduled tasks', () => {
    expect(shouldSendTaskEnvelope(task({ localOnly: true }))).toBe(false);
    expect(shouldSendTaskEnvelope(task({ localOnly: false }))).toBe(true);
    expect(shouldSendTaskEnvelope(task())).toBe(true);
  });

  it('skips local plans and quick adds during terminal replay', () => {
    expect(shouldReplayTerminalTask(task({ localOnly: true }))).toBe(false);
    expect(shouldReplayTerminalTask(task({ kind: 'quick' }))).toBe(false);
    expect(shouldReplayTerminalTask(task({ kind: 'session' }))).toBe(false);
    expect(shouldReplayTerminalTask(task({ status: 'failed' }))).toBe(true);
  });

  it('skips local, quick, session and cancelled tasks during result replay', () => {
    expect(shouldReplayResults(task({ localOnly: true }))).toBe(false);
    expect(shouldReplayResults(task({ kind: 'quick' }))).toBe(false);
    expect(shouldReplayResults(task({ kind: 'session' }))).toBe(false);
    expect(shouldReplayResults(task({ status: 'cancelled' }))).toBe(false);
    expect(shouldReplayResults(task({ status: 'failed' }))).toBe(true);
  });
});

describe('session capability gating', () => {
  const payload = {
    sessionId: 'session:00000000-0000-4000-8000-000000000000',
  } as unknown as SessionCollectPayload;

  it('requires a connected, ready desktop that advertised collect.session', () => {
    expect(canSendSessionEnvelopes({ status: 'connecting', featuresSeen: true })).toBe(false);
    expect(canSendSessionEnvelopes({ status: 'connected' })).toBe(false);
    expect(canSendSessionEnvelopes({ status: 'connected', featuresSeen: true, features: [] })).toBe(
      false,
    );
    expect(
      canSendSessionEnvelopes({
        status: 'connected',
        featuresSeen: true,
        features: ['collect.quick'],
      }),
    ).toBe(false);
    expect(
      canSendSessionEnvelopes({
        status: 'connected',
        featuresSeen: true,
        features: ['collect.session'],
      }),
    ).toBe(true);
  });

  it('never hands a session payload to the messenger before a positive ready', () => {
    const send = vi.fn();
    expect(deliverSessionPayload({ status: 'connected' }, send, payload)).toBe(false);
    expect(
      deliverSessionPayload(
        { status: 'connected', featuresSeen: true, features: [] },
        send,
        payload,
      ),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();

    expect(
      deliverSessionPayload(
        { status: 'connected', featuresSeen: true, features: ['collect.session'] },
        send,
        payload,
      ),
    ).toBe(true);
    expect(send).toHaveBeenCalledWith(payload);
  });
});

describe('collection platform gate', () => {
  it('keeps the default-enabled marketplaces and rejects a disabled one', () => {
    const statuses = defaultPlatformStatusTable();
    expect(shouldRejectCollectionTask(statuses, 'etsy')).toBe(false);
    expect(shouldRejectCollectionTask(statuses, 'temu')).toBe(false);

    statuses.temu = { ...statuses.temu, enabled: false };
    expect(shouldRejectCollectionTask(statuses, 'temu')).toBe(true);
    expect(shouldRejectCollectionTask(statuses, 'facebook')).toBe(false);
  });
});

describe('collect.task gate decisions', () => {
  it('gates fresh, active and terminal rerun tasks on a disabled platform', () => {
    const statuses = defaultPlatformStatusTable();
    statuses.etsy = { ...statuses.etsy, enabled: false };

    expect(decideCollectTaskGate(statuses, 'etsy', undefined, false)).toBe('start-and-fail');
    expect(decideCollectTaskGate(statuses, 'etsy', { status: 'running' }, false)).toBe(
      'fail-active',
    );
    // A disabled rerun is rejected before accept so the previous results
    // (deleted by a real rerun reset) stay intact.
    expect(decideCollectTaskGate(statuses, 'etsy', { status: 'completed' }, true)).toBe(
      'reject-rerun',
    );
    expect(decideCollectTaskGate(statuses, 'etsy', { status: 'completed' }, false)).toBe('ignore');
  });

  it('never gates an enabled or unknown platform', () => {
    const statuses = defaultPlatformStatusTable();
    expect(decideCollectTaskGate(statuses, 'etsy', undefined, true)).toBeUndefined();
    statuses.etsy = { ...statuses.etsy, enabled: false };
    expect(
      decideCollectTaskGate(statuses, 'facebook', { status: 'completed' }, true),
    ).toBeUndefined();
  });
});

describe('collectionTabPolicy', () => {
  it('keeps manual tasks in the foreground', () => {
    expect(collectionTabPolicy(undefined)).toEqual({ active: true, focus: true });
  });

  it('keeps review runs in the background even when manually started', () => {
    expect(collectionTabPolicy(undefined, 'reviews')).toEqual({ active: false, focus: false });
  });

  it('opens scheduled tasks in an inactive tab without focusing it', () => {
    expect(collectionTabPolicy('schedule:00000000-0000-4000-8000-000000000001')).toEqual({
      active: false,
      focus: false,
    });
  });
});

class FakeChannelClient {
  readonly connectCalls: Array<{ repair?: boolean } | undefined> = [];
  readonly send = vi.fn();
  readonly disconnect = vi.fn();
  isReady = false;
  connected = false;
  status: ChannelClientStatus = { status: 'disconnected' };

  async connect(options?: { repair?: boolean }): Promise<void> {
    this.connectCalls.push(options);
  }

  onStatus(): () => void {
    return () => undefined;
  }

  onEnvelope(): () => void {
    return () => undefined;
  }
}

/** Private fields overridden so these tests exercise only request routing. */
interface RuntimeSeams {
  started: Promise<void> | null;
  channelClient: ChannelClient | null;
  connection: ChannelClientStatus;
  store: { list(): Promise<TaskRecord[]> };
  quickAdd: { prune(): Promise<void>; replay(limit: number): Promise<void> };
  scheduler: { kick(): Promise<void> };
  snapshot(): Promise<ExtensionState>;
}

function emptyState(connection: ChannelClientStatus['status']): ExtensionState {
  return {
    connection,
    connectionError: null,
    extensionId: 'test-extension',
    tasks: [],
    activeTask: null,
    resultCount: 0,
    unsyncedQuickCount: 0,
    quickAddLastError: null,
    lastErrorCode: null,
    schedules: [],
    dueReminderCount: 0,
    pacing: [],
    activeSession: null,
    platformStatuses: defaultPlatformStatusTable(),
  };
}

function createRuntime(channel: FakeChannelClient): {
  runtime: ExtensionRuntime;
  seams: RuntimeSeams;
} {
  const runtime = new ExtensionRuntime({
    createChannel: () => channel as unknown as ChannelClient,
  });
  const seams = runtime as unknown as RuntimeSeams;
  seams.started = Promise.resolve();
  seams.channelClient = channel as unknown as ChannelClient;
  seams.store = { list: async () => [] };
  seams.quickAdd = { prune: async () => undefined, replay: async () => undefined };
  seams.scheduler = { kick: async () => undefined };
  seams.snapshot = async () => emptyState(seams.connection.status);
  return { runtime, seams };
}

describe('channel.repair request', () => {
  it('reconnects with the repair flag', async () => {
    const channel = new FakeChannelClient();
    const { runtime } = createRuntime(channel);

    const response = await runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.repair',
    });

    expect(response.ok).toBe(true);
    expect(channel.connectCalls).toEqual([{ repair: true }]);
  });

  it('keeps channel.reconnect as a normal connect', async () => {
    const channel = new FakeChannelClient();
    const { runtime } = createRuntime(channel);

    const response = await runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.reconnect',
    });

    expect(response.ok).toBe(true);
    expect(channel.connectCalls).toEqual([undefined]);
  });

  it('does not tear down a pairing that is already waiting for approval', async () => {
    const channel = new FakeChannelClient();
    const { runtime, seams } = createRuntime(channel);
    seams.connection = { status: 'pairing' };

    const response = await runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.repair',
    });

    expect(response.ok).toBe(true);
    expect(channel.connectCalls).toEqual([]);
    expect(channel.disconnect).not.toHaveBeenCalled();
  });

  it('shares one connection across concurrent repair requests', async () => {
    const channel = new FakeChannelClient();
    const { runtime } = createRuntime(channel);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    channel.connect = async (options?: { repair?: boolean }): Promise<void> => {
      channel.connectCalls.push(options);
      await gate;
    };

    const first = runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.repair',
    });
    const second = runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.repair',
    });
    release?.();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);

    expect(firstResponse.ok).toBe(true);
    expect(secondResponse.ok).toBe(true);
    expect(channel.connectCalls).toEqual([{ repair: true }]);
  });
});

describe('desktop.launch', () => {
  it('returns ok immediately while the desktop waits for approval', async () => {
    const channel = new FakeChannelClient();
    const { runtime, seams } = createRuntime(channel);
    seams.connection = { status: 'pairing' };

    const response = await runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'desktop.launch',
    });

    expect(response).toMatchObject({
      ok: true,
      state: { connection: 'pairing' },
    });
  });

  it('returns the stable unauthorized code instead of waiting', async () => {
    const channel = new FakeChannelClient();
    const { runtime, seams } = createRuntime(channel);
    seams.connection = { status: 'unauthorized' };

    const response = await runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'desktop.launch',
    });

    expect(response).toMatchObject({
      ok: false,
      code: 'DESKTOP_UNAUTHORIZED',
      error: expect.stringContaining('重新授权') as string,
    });
  });

  it('focuses an already ready desktop', async () => {
    const channel = new FakeChannelClient();
    channel.isReady = true;
    const { runtime, seams } = createRuntime(channel);
    seams.connection = { status: 'connected' };

    const response = await runtime.handleRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'desktop.launch',
    });

    expect(response.ok).toBe(true);
    expect(channel.send).toHaveBeenCalledTimes(1);
  });
});

interface DesktopRuntimeSeams {
  started: Promise<void> | null;
  initialized: boolean;
  channelClient: ChannelClient | null;
  connection: ChannelClientStatus;
  store: TaskStore;
  results: ResultStore;
  tasks: TaskDispatcher;
  messenger: OutboundMessenger;
  scheduler: { kick(): Promise<void>; release(taskId: string): Promise<void> };
  platformStatus: { load(): Promise<ReturnType<typeof defaultPlatformStatusTable>> };
  pacing: { clearRequiresUser(platform: string): Promise<void> };
  scheduleRunner: { recordOutcome(task: TaskRecord): Promise<boolean> };
  snapshot(): Promise<ExtensionState>;
  publishTaskChange(task: TaskRecord): void;
}

const RUNTIME_TIMESTAMP = '2026-12-16T00:00:00.000Z';

function desktopEnvelope(
  type: string,
  payload: Record<string, unknown>,
  correlationId: string,
): MessageEnvelope {
  return {
    id: `message-${type}`,
    version: '1',
    type,
    timestamp: RUNTIME_TIMESTAMP,
    source: 'desktop',
    target: 'extension',
    correlationId,
    payload,
  };
}

async function createDesktopRuntime() {
  const runtime = new ExtensionRuntime({
    createChannel: () => new FakeChannelClient() as unknown as ChannelClient,
  });
  const sent: MessageEnvelope[] = [];
  const client = {
    send: (envelope: MessageEnvelope) => {
      sent.push(envelope);
    },
  } as unknown as ChannelClient;
  const messenger = new OutboundMessenger(client, () => RUNTIME_TIMESTAMP);
  const store = await TaskStore.open('background-runtime-test');
  await store.clear();
  const results = await ResultStore.open('background-runtime-test');
  await results.clear();
  const checkpoints = await CheckpointStore.open('background-runtime-test');
  await checkpoints.clear();
  const seams = runtime as unknown as DesktopRuntimeSeams;
  seams.started = Promise.resolve();
  seams.initialized = false;
  seams.connection = { status: 'connected' };
  seams.channelClient = client as unknown as ChannelClient;
  seams.store = store;
  seams.results = results;
  seams.messenger = messenger;
  seams.scheduler = { kick: async () => undefined, release: async () => undefined };
  seams.platformStatus = { load: async () => defaultPlatformStatusTable() };
  seams.pacing = { clearRequiresUser: async () => undefined };
  seams.scheduleRunner = { recordOutcome: async () => false };
  seams.snapshot = async () => emptyState(seams.connection.status);
  const onChange = (task: TaskRecord): void => {
    seams.publishTaskChange(task);
  };
  seams.tasks = new TaskDispatcher({
    store,
    results,
    checkpoints,
    now: () => RUNTIME_TIMESTAMP,
    onChange,
    onResult: (outcome) => {
      if (outcome.task !== undefined) {
        messenger.collectResult(outcome.record);
      }
    },
  });
  const internals = runtime as unknown as {
    handleDesktopMessage(envelope: MessageEnvelope): Promise<void>;
    replayPersistedResults(): Promise<void>;
    startTask(task: TaskRecord): void;
  };
  return { runtime, seams, internals, sent, store, results, messenger };
}

describe('collection task protocol handling', () => {
  it('re-acknowledges duplicate collect.task deliveries for active tasks', async () => {
    const { internals, sent, store } = await createDesktopRuntime();

    for (const status of ['accepted', 'running'] as const) {
      const taskId = `task-dup-${status}`;
      await store.put({
        ...taskDefaults(),
        taskId,
        status,
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        recordsCollected: 0,
        updatedAt: RUNTIME_TIMESTAMP,
      });
      sent.length = 0;

      await internals.handleDesktopMessage(
        desktopEnvelope(
          'collect.task',
          {
            taskId,
            platform: 'etsy',
            action: 'search',
            url: 'https://www.etsy.com/search?q=mug',
            mode: 'resume',
            attemptId: `attempt-${status}`,
            leaseMs: 60_000,
          },
          taskId,
        ),
      );

      const accepted = sent.filter((message) => message.type === 'task.accepted');
      expect(accepted).toHaveLength(1);
      expect(accepted[0]?.payload).toMatchObject({
        taskId,
        attemptId: `attempt-${status}`,
        acceptedAt: RUNTIME_TIMESTAMP,
      });
    }
  });

  it('emits heartbeats while a task is running and stops on completion', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    let releaseExtract: (() => void) | undefined;
    const extractGate = new Promise<void>((resolve) => {
      releaseExtract = resolve;
    });
    try {
      const { seams, internals, sent, store } = await createDesktopRuntime();
      seams.tasks = new TaskDispatcher({
        store,
        now: () => RUNTIME_TIMESTAMP,
        extract: async () => {
          await extractGate;
          return { records: [], warnings: [], done: true };
        },
        onChange: (task) => {
          seams.publishTaskChange(task);
        },
      });
      const task: TaskRecord = {
        ...taskDefaults(),
        taskId: 'task-heartbeat',
        status: 'accepted',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        recordsCollected: 0,
        attemptId: 'attempt-heartbeat',
        checkpoint: 'page:0',
        createdAt: RUNTIME_TIMESTAMP,
        updatedAt: RUNTIME_TIMESTAMP,
      };
      await store.put(task);

      internals.startTask(task);
      for (let index = 0; index < 20; index += 1) {
        await vi.advanceTimersByTimeAsync(0);
        if ((await store.get(task.taskId))?.status === 'running') {
          break;
        }
      }
      expect((await store.get(task.taskId))?.status).toBe('running');
      sent.length = 0;

      await vi.advanceTimersByTimeAsync(TASK_HEARTBEAT_INTERVAL_MS);
      const heartbeats = sent.filter((message) => message.type === 'task.heartbeat');
      expect(heartbeats.length).toBeGreaterThan(0);
      expect(heartbeats[0]?.payload).toEqual({
        taskId: 'task-heartbeat',
        attemptId: 'attempt-heartbeat',
        at: RUNTIME_TIMESTAMP,
        phase: 'extracting',
        pageIndex: 0,
        recordsCollected: 0,
      });

      releaseExtract?.();
      for (let index = 0; index < 20; index += 1) {
        await vi.advanceTimersByTimeAsync(0);
        if ((await store.get(task.taskId))?.status === 'completed') {
          break;
        }
      }
      expect((await store.get(task.taskId))?.status).toBe('completed');
      const countAfterCompletion = sent.filter(
        (message) => message.type === 'task.heartbeat',
      ).length;
      await vi.advanceTimersByTimeAsync(TASK_HEARTBEAT_INTERVAL_MS * 2);
      expect(sent.filter((message) => message.type === 'task.heartbeat')).toHaveLength(
        countAfterCompletion,
      );
    } finally {
      releaseExtract?.();
      vi.useRealTimers();
    }
  });

  it('heartbeats queued accepted tasks without duplicate timers and stops on pause/cancel', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { internals, sent, store } = await createDesktopRuntime();
      const taskId = 'task-queued-heartbeat';
      const payload = {
        taskId,
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        mode: 'resume',
        attemptId: 'attempt-queued',
        leaseMs: 60_000,
      };
      await internals.handleDesktopMessage(desktopEnvelope('collect.task', payload, taskId));
      expect((await store.get(taskId))?.status).toBe('accepted');
      sent.length = 0;

      await vi.advanceTimersByTimeAsync(TASK_HEARTBEAT_INTERVAL_MS);
      const first = sent.filter((message) => message.type === 'task.heartbeat');
      expect(first).toHaveLength(1);
      expect(first[0]?.payload).toEqual({
        taskId,
        attemptId: 'attempt-queued',
        at: RUNTIME_TIMESTAMP,
        phase: 'opening_tab',
        pageIndex: 0,
        recordsCollected: 0,
      });

      // A duplicate delivery re-acks but must not create a second interval.
      await internals.handleDesktopMessage(desktopEnvelope('collect.task', payload, taskId));
      sent.length = 0;
      await vi.advanceTimersByTimeAsync(TASK_HEARTBEAT_INTERVAL_MS);
      expect(sent.filter((message) => message.type === 'task.heartbeat')).toHaveLength(1);

      await internals.handleDesktopMessage(desktopEnvelope('collect.pause', { taskId }, taskId));
      expect((await store.get(taskId))?.status).toBe('paused');
      sent.length = 0;
      await vi.advanceTimersByTimeAsync(TASK_HEARTBEAT_INTERVAL_MS * 2);
      expect(sent.filter((message) => message.type === 'task.heartbeat')).toHaveLength(0);

      const cancelId = 'task-queued-cancel';
      await internals.handleDesktopMessage(
        desktopEnvelope(
          'collect.task',
          {
            taskId: cancelId,
            platform: 'etsy',
            action: 'search',
            url: 'https://www.etsy.com/search?q=mug',
            mode: 'resume',
            attemptId: 'attempt-cancel',
            leaseMs: 60_000,
          },
          cancelId,
        ),
      );
      sent.length = 0;
      await internals.handleDesktopMessage(
        desktopEnvelope('collect.cancel', { taskId: cancelId }, cancelId),
      );
      expect((await store.get(cancelId))?.status).toBe('cancelled');
      sent.length = 0;
      await vi.advanceTimersByTimeAsync(TASK_HEARTBEAT_INTERVAL_MS * 2);
      expect(sent.filter((message) => message.type === 'task.heartbeat')).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('re-accepts a paused task on mode resume and kicks the scheduler', async () => {
    const { seams, internals, sent, store, results } = await createDesktopRuntime();
    const kick = vi.fn(async () => undefined);
    seams.scheduler = { kick, release: async () => undefined };
    const taskId = 'task-resume-paused';
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'paused',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      checkpoint: 'page:2',
      recordsCollected: 1,
      resultCount: 1,
      error: 'paused after a failure',
      errorCode: 'RATE_LIMITED',
      failure: {
        code: 'RATE_LIMITED',
        kind: 'rate_limited',
        message: 'slow down',
        stage: 'pacing',
        retryable: true,
        attempt: 1,
      },
      attemptId: 'attempt-old',
      acceptedAt: '2026-12-15T00:00:00.000Z',
      updatedAt: RUNTIME_TIMESTAMP,
    });
    await results.ingest({
      taskId,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      records: [{ platform: 'etsy', externalId: 'a' }],
      extractedAt: RUNTIME_TIMESTAMP,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });
    sent.length = 0;

    await internals.handleDesktopMessage(
      desktopEnvelope(
        'collect.task',
        {
          taskId,
          platform: 'etsy',
          action: 'search',
          url: 'https://www.etsy.com/search?q=mug',
          mode: 'resume',
          attemptId: 'attempt-resume',
          checkpoint: 'page:0',
          leaseMs: 60_000,
        },
        taskId,
      ),
    );

    const stored = await store.get(taskId);
    expect(stored).toMatchObject({
      status: 'accepted',
      checkpoint: 'page:2',
      recordsCollected: 1,
      resultCount: 1,
      attemptId: 'attempt-resume',
      acceptedAt: RUNTIME_TIMESTAMP,
    });
    expect(stored?.error).toBeUndefined();
    expect(stored?.errorCode).toBeUndefined();
    expect(stored?.failure).toBeUndefined();
    expect(await results.listByTask(taskId)).toHaveLength(1);
    const accepted = sent.filter((message) => message.type === 'task.accepted');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.payload).toMatchObject({
      taskId,
      attemptId: 'attempt-resume',
      acceptedAt: RUNTIME_TIMESTAMP,
    });
    expect(kick).toHaveBeenCalledTimes(1);

    await internals.handleDesktopMessage(desktopEnvelope('collect.pause', { taskId }, taskId));
  });

  it('honours explicit rerun for a paused task and clears persisted results', async () => {
    const { seams, internals, sent, store, results } = await createDesktopRuntime();
    const kick = vi.fn(async () => undefined);
    seams.scheduler = { kick, release: async () => undefined };
    const taskId = 'task-rerun-paused';
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'paused',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      checkpoint: 'page:2',
      recordsCollected: 1,
      resultCount: 1,
      error: 'old failure',
      errorCode: 'EXTRACTION_FAILED',
      failure: {
        code: 'EXTRACTION_FAILED',
        kind: 'transient',
        message: 'old failure',
        stage: 'extracting',
        retryable: true,
        attempt: 1,
      },
      attemptId: 'attempt-old',
      updatedAt: RUNTIME_TIMESTAMP,
    });
    await results.ingest({
      taskId,
      platform: 'etsy',
      pageUrl: 'https://www.etsy.com/search?q=mug',
      records: [{ platform: 'etsy', externalId: 'old' }],
      extractedAt: RUNTIME_TIMESTAMP,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: [],
    });
    sent.length = 0;

    await internals.handleDesktopMessage(
      desktopEnvelope(
        'collect.task',
        {
          taskId,
          platform: 'etsy',
          action: 'search',
          url: 'https://www.etsy.com/search?q=mug',
          mode: 'rerun',
          attemptId: 'attempt-rerun',
          leaseMs: 60_000,
        },
        taskId,
      ),
    );

    const stored = await store.get(taskId);
    expect(stored).toMatchObject({
      status: 'accepted',
      recordsCollected: 0,
      resultCount: 0,
      attemptId: 'attempt-rerun',
      acceptedAt: RUNTIME_TIMESTAMP,
    });
    expect(stored?.checkpoint).toBeUndefined();
    expect(stored?.error).toBeUndefined();
    expect(stored?.errorCode).toBeUndefined();
    expect(stored?.failure).toBeUndefined();
    expect(await results.listByTask(taskId)).toEqual([]);
    const accepted = sent.filter((message) => message.type === 'task.accepted');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.payload).toMatchObject({
      taskId,
      attemptId: 'attempt-rerun',
      acceptedAt: RUNTIME_TIMESTAMP,
    });
    expect(kick).toHaveBeenCalledTimes(1);

    await internals.handleDesktopMessage(desktopEnvelope('collect.pause', { taskId }, taskId));
  });

  it('re-emits task.completed for collect.resume after the task finished', async () => {
    const { seams, internals, sent, store } = await createDesktopRuntime();
    const kick = vi.fn(async () => undefined);
    seams.scheduler = { kick, release: async () => undefined };
    const taskId = 'task-resume-completed';
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'completed',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      recordsCollected: 1,
      updatedAt: RUNTIME_TIMESTAMP,
    });
    sent.length = 0;

    await internals.handleDesktopMessage(desktopEnvelope('collect.resume', { taskId }, taskId));

    expect(sent.filter((message) => message.type === 'task.completed')).toEqual([
      expect.objectContaining({ correlationId: taskId, payload: { taskId } }),
    ]);
    expect(sent.some((message) => message.type === 'task.accepted')).toBe(false);
    expect((await store.get(taskId))?.status).toBe('completed');
    expect(kick).not.toHaveBeenCalled();
  });

  it('re-emits task.failed for collect.resume after the task failed', async () => {
    const { internals, sent, store } = await createDesktopRuntime();
    const taskId = 'task-resume-failed';
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'failed',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      recordsCollected: 0,
      error: 'page blocked',
      errorCode: 'FORBIDDEN',
      attemptId: 'attempt-failed',
      updatedAt: RUNTIME_TIMESTAMP,
    });
    sent.length = 0;

    await internals.handleDesktopMessage(desktopEnvelope('collect.resume', { taskId }, taskId));

    const failed = sent.filter((message) => message.type === 'task.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]?.payload).toMatchObject({
      taskId,
      error: 'page blocked',
      errorCode: 'FORBIDDEN',
      attemptId: 'attempt-failed',
    });
    expect(sent.some((message) => message.type === 'task.accepted')).toBe(false);
    expect((await store.get(taskId))?.status).toBe('failed');
  });

  it('still resumes paused tasks on collect.resume', async () => {
    const { seams, internals, sent, store } = await createDesktopRuntime();
    const kick = vi.fn(async () => undefined);
    seams.scheduler = { kick, release: async () => undefined };
    const taskId = 'task-resume-paused-envelope';
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'paused',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      checkpoint: 'page:1',
      recordsCollected: 1,
      updatedAt: RUNTIME_TIMESTAMP,
    });
    sent.length = 0;

    await internals.handleDesktopMessage(desktopEnvelope('collect.resume', { taskId }, taskId));

    expect(await store.get(taskId)).toMatchObject({ status: 'accepted', checkpoint: 'page:1' });
    const accepted = sent.filter((message) => message.type === 'task.accepted');
    expect(accepted).toHaveLength(1);
    expect(accepted[0]?.payload).toMatchObject({ taskId });
    expect(kick).toHaveBeenCalledTimes(1);

    await internals.handleDesktopMessage(desktopEnvelope('collect.pause', { taskId }, taskId));
  });

  it('does not re-emit terminal envelopes for local, quick, session or cancelled tasks', async () => {
    const { internals, sent, store } = await createDesktopRuntime();
    const tasks: TaskRecord[] = [
      {
        ...taskDefaults(),
        taskId: 'task-resume-local',
        status: 'completed',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        scheduleId: 'schedule:00000000-0000-4000-8000-000000000001',
        localOnly: true,
        recordsCollected: 1,
        updatedAt: RUNTIME_TIMESTAMP,
      },
      {
        ...taskDefaults(),
        taskId: 'task-resume-quick',
        status: 'failed',
        kind: 'quick',
        error: 'quick failed',
        recordsCollected: 0,
        updatedAt: RUNTIME_TIMESTAMP,
      },
      {
        ...taskDefaults(),
        taskId: 'task-resume-session',
        status: 'completed',
        kind: 'session',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        recordsCollected: 1,
        updatedAt: RUNTIME_TIMESTAMP,
      },
      {
        ...taskDefaults(),
        taskId: 'task-resume-cancelled',
        status: 'cancelled',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        recordsCollected: 0,
        updatedAt: RUNTIME_TIMESTAMP,
      },
    ];
    for (const record of tasks) {
      await store.put(record);
    }
    sent.length = 0;

    for (const record of tasks) {
      await internals.handleDesktopMessage(
        desktopEnvelope('collect.resume', { taskId: record.taskId }, record.taskId),
      );
    }

    expect(sent).toEqual([]);
  });

  it('marks acknowledged results delivered and skips them on replay', async () => {
    const { internals, sent, store, results } = await createDesktopRuntime();
    const taskId = 'task-result-ack';
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'completed',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      recordsCollected: 2,
      updatedAt: RUNTIME_TIMESTAMP,
    });
    for (const chunkIndex of [0, 1]) {
      await results.ingest({
        taskId,
        platform: 'etsy',
        pageUrl: 'https://www.etsy.com/search?q=mug',
        records: [{ id: chunkIndex + 1 }],
        extractedAt: RUNTIME_TIMESTAMP,
        pageIndex: 0,
        chunkIndex,
        warnings: [],
      });
    }

    await internals.handleDesktopMessage(
      desktopEnvelope(
        'collect.result.ack',
        {
          taskId,
          pageIndex: 0,
          chunkIndex: 0,
          processedAt: '2026-12-16T00:01:00.000Z',
        },
        taskId,
      ),
    );

    expect((await results.get(`${taskId}:0:0`))?.deliveredAt).toBe('2026-12-16T00:01:00.000Z');
    expect((await results.get(`${taskId}:0:1`))?.deliveredAt).toBeUndefined();

    sent.length = 0;
    await internals.replayPersistedResults();
    const replayed = sent.filter((message) => message.type === 'collect.result');
    expect(replayed).toHaveLength(1);
    expect(replayed[0]?.payload).toMatchObject({
      taskId,
      pageIndex: 0,
      chunkIndex: 1,
    });
  });

  it('sends structured failures with attempt ids on terminal failures', async () => {
    const { runtime, sent, store } = await createDesktopRuntime();
    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited' as const,
      message: 'slow down',
      stage: 'pacing',
      retryable: true,
      retryAfterMs: 5_000,
      attempt: 1,
      platform: 'etsy',
    };
    await store.put({
      ...taskDefaults(),
      taskId: 'task-terminal-fail',
      status: 'accepted',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      recordsCollected: 0,
      attemptId: 'attempt-terminal',
      checkpoint: 'page:1',
      updatedAt: RUNTIME_TIMESTAMP,
    });

    await runtime.failTask('task-terminal-fail', 'slow down', 'RATE_LIMITED', failure);

    const failed = sent.find((message) => message.type === 'task.failed');
    expect(failed?.payload).toMatchObject({
      taskId: 'task-terminal-fail',
      error: 'slow down',
      errorCode: 'RATE_LIMITED',
      failure,
      attemptId: 'attempt-terminal',
      checkpoint: 'page:1',
      retryAfterMs: 5_000,
    });
  });
});

describe('startup replay', () => {
  it('replays only undelivered persisted results during bootstrap', async () => {
    const taskId = 'task-startup-replay';
    const store = await TaskStore.open();
    const results = await ResultStore.open();
    await store.put({
      ...taskDefaults(),
      taskId,
      status: 'completed',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      recordsCollected: 2,
      resultCount: 2,
      updatedAt: RUNTIME_TIMESTAMP,
    });
    for (const chunkIndex of [0, 1]) {
      await results.ingest({
        taskId,
        platform: 'etsy',
        pageUrl: 'https://www.etsy.com/search?q=mug',
        records: [{ platform: 'etsy', externalId: `chunk-${chunkIndex}` }],
        extractedAt: RUNTIME_TIMESTAMP,
        pageIndex: 0,
        chunkIndex,
        warnings: [],
      });
    }
    await results.markDelivered(`${taskId}:0:0`, '2026-12-16T00:01:00.000Z');

    const channel = new FakeChannelClient();
    const runtime = new ExtensionRuntime({
      createChannel: () => channel as unknown as ChannelClient,
    });

    await runtime.start();

    const replay = channel.send.mock.calls
      .map(([envelope]) => envelope as MessageEnvelope)
      .filter((envelope) => envelope.type === 'collect.result');
    expect(replay).toHaveLength(1);
    expect(replay[0]?.correlationId).toBe(taskId);
    expect(replay[0]?.payload).toMatchObject({
      taskId,
      platform: 'etsy',
      pageIndex: 0,
      chunkIndex: 1,
      records: [{ platform: 'etsy', externalId: 'chunk-1' }],
    });
  });
});
