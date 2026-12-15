import type { SessionCollectPayload } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it, vi } from 'vitest';

import { defaultPlatformStatusTable } from './platforms/status';
import type { TaskRecord } from './storage/db';
import type { ChannelClient, ChannelClientStatus } from './messaging/channel-client';
import { INTERNAL_MESSAGE_TYPE, type ExtensionState } from './messaging/internal';
import { toPageResult } from './task-engine/page-runtime';
import type { ExtractPageInput } from './task-engine/dispatcher';
import {
  canSendSessionEnvelopes,
  collectionTabPolicy,
  decideCollectTaskGate,
  deliverSessionPayload,
  ExtensionRuntime,
  pacingFailureCode,
  shouldRejectCollectionTask,
  shouldReplayResults,
  shouldReplayTerminalTask,
  shouldSendTaskEnvelope,
} from './entrypoints/background';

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
