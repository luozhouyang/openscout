import type { SocialCaptureBatchPayload, SocialCaptureRecord } from '@product-scout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PLATFORM_STATUS_STORAGE_KEY } from '../../platforms/status.ts';
import {
  SOCIAL_CAPTURE_ARM_MESSAGE,
  SOCIAL_CAPTURE_READY_MESSAGE,
} from '../../host/social/bridge.ts';
import { SOCIAL_HOOK_CONTROL_CHANNEL } from '../../host/social/hook-control.ts';
import { SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE } from '../../host/social/session-wiring.ts';
import {
  SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
} from '../task/social-dispatcher.ts';
import { CONTENT_PING_MESSAGE } from '../../host/execution/tab-manager.ts';

const NOW = '2026-12-12T00:00:00.000Z';

const state = vi.hoisted(() => ({
  listeners: [] as ((message: unknown, sender: unknown) => unknown)[],
  invalidated: [] as (() => void)[],
  storageListeners: [] as ((
    changes: Record<string, { newValue?: unknown }>,
    areaName: string,
  ) => void)[],
  sent: [] as unknown[],
  /** Ordered hook-control actions and runtime message types. */
  events: [] as string[],
  hookActions: [] as string[],
  adapterCapabilities: { search: true, detail: true, comments: true },
  platformEnabled: false,
  deferPlatformGet: false,
  platformGetStarted: undefined as (() => void) | undefined,
  platformGetGate: undefined as Promise<void> | undefined,
  sessionControllers: [] as { state(): { status: string; stopReason?: string } }[],
  scrollCalls: 0,
  pending: [] as Record<string, unknown>[],
  acceptCalls: 0,
  neverClears: false,
  blockNextDrain: false,
  drainStarted: undefined as (() => void) | undefined,
  drainGate: undefined as Promise<void> | undefined,
  nextBatch: 0,
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      id: 'test-extension',
      sendMessage: async (message: unknown) => {
        state.sent.push(message);
        const type =
          typeof message === 'object' && message !== null
            ? (message as { type?: unknown }).type
            : undefined;
        if (typeof type === 'string') {
          state.events.push(`runtime:${type}`);
        }
        return undefined;
      },
      onMessage: {
        addListener: (listener: (message: unknown, sender: unknown) => unknown) => {
          state.listeners.push(listener);
        },
        removeListener: (listener: (message: unknown, sender: unknown) => unknown) => {
          const index = state.listeners.indexOf(listener);
          if (index >= 0) {
            state.listeners.splice(index, 1);
          }
        },
      },
    },
    storage: {
      local: {
        get: async (key: string) => {
          if (key === PLATFORM_STATUS_STORAGE_KEY) {
            if (state.deferPlatformGet) {
              state.platformGetStarted?.();
              await state.platformGetGate;
            }
            return {
              [key]: {
                version: 1,
                platforms: { reddit: { enabled: state.platformEnabled, login: 'unknown' } },
              },
            };
          }
          return { [key]: false };
        },
        set: async (values: Record<string, unknown>) => {
          const persisted = values[PLATFORM_STATUS_STORAGE_KEY];
          if (typeof persisted !== 'object' || persisted === null) {
            return;
          }
          const platforms = (persisted as { platforms?: Record<string, unknown> }).platforms;
          const reddit = platforms?.['reddit'];
          if (typeof reddit === 'object' && reddit !== null) {
            const enabled = (reddit as { enabled?: unknown }).enabled;
            if (typeof enabled === 'boolean') {
              state.platformEnabled = enabled;
            }
          }
        },
      },
      onChanged: {
        addListener: (
          listener: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void,
        ) => {
          state.storageListeners.push(listener);
        },
        removeListener: (
          listener: (changes: Record<string, { newValue?: unknown }>, areaName: string) => void,
        ) => {
          const index = state.storageListeners.indexOf(listener);
          if (index >= 0) {
            state.storageListeners.splice(index, 1);
          }
        },
      },
    },
  },
}));

vi.mock('../../platforms/social-registry.ts', () => {
  const adapter = {
    platform: 'reddit',
    version: 'test',
    get capabilities() {
      return state.adapterCapabilities;
    },
    matchesPage: () => 'search',
    buildSearchUrl: () => 'https://www.reddit.com/search/?q=mug',
    matchesResponse: () => true,
    normalize: () => ({ posts: [], comments: [], warnings: [] }),
  };
  return {
    socialAdapterRegistry: {
      forUrl: () => adapter,
      get: () => adapter,
      all: () => [adapter],
    },
  };
});

vi.mock('./normalizer', () => ({
  createPageNormalizer: (options: { queue: { enqueue(record: unknown): Promise<unknown> } }) => ({
    accept: async (message: { body?: { n?: number } }) => {
      state.acceptCalls += 1;
      const n = message.body?.n ?? 0;
      await options.queue.enqueue({
        schemaVersion: 1,
        captureId: `capture-${n}`,
        platform: 'reddit',
        externalId: `post-${n}`,
        kind: 'post',
        url: `https://www.reddit.com/r/mugs/comments/${n}`,
        provenance: {
          accessMethod: 'user-assisted',
          provider: 'chrome-extension',
          sourceUrl: `https://www.reddit.com/r/mugs/comments/${n}`,
          capturedAt: NOW,
        },
      });
      return { posts: 1, comments: 0, warnings: [] };
    },
  }),
}));

vi.mock('./capture-engine', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./capture-engine.ts')>();
  return {
    ...actual,
    createSocialSessionController: (
      options: Parameters<typeof actual.createSocialSessionController>[0],
    ) => {
      const controller = actual.createSocialSessionController(options);
      state.sessionControllers.push(controller);
      return controller;
    },
  };
});

vi.mock('./scroll', () => ({
  createJitteredScroller: () => ({
    step: async () => {
      state.scrollCalls += 1;
      return 'empty';
    },
    pauseForUserInput: () => undefined,
    isPaused: () => false,
  }),
}));

vi.mock('../../host/social/bridge.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../host/social/bridge.ts')>();
  return {
    ...actual,
    parseHookMessage: (event: { data?: { observation?: unknown } }) => event.data?.observation,
  };
});

vi.mock('../../../messaging/social-capture', () => {
  class Queue {
    async enqueue(value: unknown): Promise<{ accepted: boolean; duplicate: boolean }> {
      state.pending.push(value as Record<string, unknown>);
      return { accepted: true, duplicate: false };
    }

    async enqueueComment(): Promise<{ accepted: boolean; duplicate: boolean }> {
      return { accepted: false, duplicate: false };
    }

    async drainPayload(input: {
      mode: 'task' | 'session';
      taskId?: string;
      sessionId?: string;
    }): Promise<SocialCaptureBatchPayload | undefined> {
      if (state.blockNextDrain) {
        state.blockNextDrain = false;
        state.drainStarted?.();
        await state.drainGate;
      }
      if (state.pending.length === 0) {
        return undefined;
      }
      const records = state.pending.slice(0, 50) as SocialCaptureRecord[];
      const batchIndex = state.nextBatch;
      state.nextBatch += 1;
      return {
        batchId: `batch-${batchIndex}`,
        ...(input.mode === 'task'
          ? { taskId: input.taskId ?? 'task-1' }
          : { sessionId: input.sessionId ?? 'session-1' }),
        platform: 'reddit',
        mode: input.mode,
        batchIndex,
        records,
        comments: [],
        done: true,
        warnings: [],
        capturedAt: NOW,
      };
    }

    async ack(): Promise<number> {
      if (state.neverClears) {
        return 0;
      }
      const removed = state.pending.length;
      state.pending.length = 0;
      return removed;
    }

    async pendingCount(): Promise<number> {
      return state.neverClears ? 1 : state.pending.length;
    }
  }
  return { SocialCaptureQueue: Queue };
});

import socialContent from '../../../entrypoints/social-content.content.ts';

function dispatchObservation(n: number, status = 200, body: unknown = { n }): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        observation: {
          url: new URL('https://api.example.com/response'),
          status,
          contentType: 'application/json',
          body,
          capturedAt: NOW,
          source: 'network',
        },
      },
    }),
  );
}

async function startContentScript(): Promise<void> {
  socialContent.main({
    onInvalidated: (callback: () => void) => {
      state.invalidated.push(callback);
    },
  } as never);
}

function sendRuntime(message: unknown): Promise<unknown> {
  const listener = state.listeners[0];
  if (listener === undefined) {
    throw new Error('content runtime listener was not registered');
  }
  return Promise.resolve(listener(message, { id: 'test-extension' }));
}

async function stopContentScript(): Promise<void> {
  for (const callback of state.invalidated.splice(0)) {
    callback();
  }
}

function dataBatches(): SocialCaptureBatchPayload[] {
  return state.sent
    .filter(
      (message): message is { type: string; payload: SocialCaptureBatchPayload } =>
        typeof message === 'object' &&
        message !== null &&
        (message as { type?: unknown }).type === SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE,
    )
    .map((message) => message.payload);
}

interface ContentStatusMessage {
  type: string;
  payload: {
    taskId?: string;
    status?: string;
    errorCode?: string;
    message?: string;
  };
}

function contentStatusMessages(): ContentStatusMessage[] {
  return state.sent.filter(
    (message): message is ContentStatusMessage =>
      typeof message === 'object' &&
      message !== null &&
      (message as { type?: unknown }).type === SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  );
}

function dispatchHookControl(action: string): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: { channel: SOCIAL_HOOK_CONTROL_CHANNEL, action },
      source: window,
      origin: window.location.origin,
    }),
  );
}

function emitPlatformStorageChange(): void {
  const changes = { [PLATFORM_STATUS_STORAGE_KEY]: { newValue: { version: 1 } } };
  for (const listener of state.storageListeners) {
    listener(changes, 'local');
  }
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(window, 'postMessage').mockImplementation((message: unknown) => {
    const action =
      typeof message === 'object' && message !== null
        ? (message as { action?: unknown }).action
        : undefined;
    if (typeof action === 'string') {
      state.hookActions.push(action);
      state.events.push(`hook:${action}`);
    }
  });
  state.listeners.length = 0;
  state.invalidated.length = 0;
  state.storageListeners.length = 0;
  state.sent.length = 0;
  state.events.length = 0;
  state.hookActions.length = 0;
  state.adapterCapabilities = { search: true, detail: true, comments: true };
  state.platformEnabled = false;
  state.deferPlatformGet = false;
  state.platformGetStarted = undefined;
  state.platformGetGate = undefined;
  state.sessionControllers.length = 0;
  state.scrollCalls = 0;
  state.pending.length = 0;
  state.acceptCalls = 0;
  state.neverClears = false;
  state.blockNextDrain = false;
  state.drainStarted = undefined;
  state.drainGate = undefined;
  state.nextBatch = 0;
  window.history.replaceState({}, '', '/search?q=mug');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('social content reset sequencing', () => {
  it('adopts pre-arm records on the first task arm and gates post-arm records', async () => {
    await startContentScript();
    try {
      dispatchObservation(1);
      await vi.waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      let releaseDrain!: () => void;
      state.blockNextDrain = true;
      state.drainGate = new Promise<void>((resolve) => {
        releaseDrain = resolve;
      });
      let markStarted!: () => void;
      const drainStarted = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      state.drainStarted = markStarted;

      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });
      await drainStarted;

      dispatchObservation(2);
      expect(state.pending).toHaveLength(1);
      expect(dataBatches()).toHaveLength(0);

      releaseDrain();
      await vi.waitFor(() => {
        expect(dataBatches().length).toBeGreaterThan(0);
      });
      const forwarded = dataBatches().flatMap((payload) => payload.records);
      // A freshly opened task tab must keep the responses its page issued
      // before the arm arrived; the gated post-arm record follows them.
      expect(forwarded.map((entry) => entry.externalId)).toEqual(['post-1', 'post-2']);
    } finally {
      await stopContentScript();
    }
  });

  it('does not let a slow older reset drain a newer generation', async () => {
    await startContentScript();
    try {
      dispatchObservation(1);
      await vi.waitFor(() => {
        expect(state.pending).toHaveLength(1);
      });

      let releaseDrain!: () => void;
      state.blockNextDrain = true;
      state.drainGate = new Promise<void>((resolve) => {
        releaseDrain = resolve;
      });
      let markStarted!: () => void;
      const drainStarted = new Promise<void>((resolve) => {
        markStarted = resolve;
      });
      state.drainStarted = markStarted;

      // Use a session arm for generation A: sessions always reset, while the
      // first task arm intentionally adopts its document's pre-arm responses.
      await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        sessionId: 'session-a',
        subject: { type: 'keyword', id: 'keyword-1' },
        depth: 'posts_metrics_comments',
      });
      await drainStarted;

      // Capture B arms while A is still blocked inside its clear pass.
      dispatchObservation(2);
      await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-b',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      dispatchObservation(3);
      expect(state.pending).toHaveLength(1);

      releaseDrain();
      await vi.waitFor(() => {
        expect(dataBatches().length).toBeGreaterThan(0);
      });
      const forwarded = dataBatches().flatMap((payload) => payload.records);
      // A's pre-arm record is cleared; A's and B's gated records are not drained
      // by A. Only B's post-arm record is sent.
      expect(forwarded.map((entry) => entry.externalId)).toEqual(['post-3']);
      expect(
        dataBatches().every(
          (payload) => payload.taskId === 'task-b' || payload.taskId === undefined,
        ),
      ).toBe(true);
    } finally {
      await stopContentScript();
    }
  });

  it('disarms a session after reset failure and ignores later hook results', async () => {
    await startContentScript();
    try {
      state.neverClears = true;
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        sessionId: 'session-1',
        subject: { type: 'keyword', id: 'keyword-1' },
        depth: 'posts_metrics_comments',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      await vi.waitFor(() => {
        expect(console.warn).toHaveBeenCalledWith(
          expect.stringContaining('session queue reset failed'),
        );
      });
      expect(dataBatches()).toHaveLength(0);
      const callsBefore = state.acceptCalls;

      dispatchObservation(9);
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
      expect(state.acceptCalls).toBe(callsBefore);
      expect(state.pending).toHaveLength(0);
    } finally {
      await stopContentScript();
    }
  });
});

describe('social content hook lifecycle', () => {
  it('installs the hook on an enabled platform before announcing ready', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      await vi.waitFor(() => {
        expect(state.events).toContain(`runtime:${SOCIAL_CAPTURE_READY_MESSAGE}`);
      });
      const installIndex = state.events.indexOf('hook:install');
      const readyIndex = state.events.indexOf(`runtime:${SOCIAL_CAPTURE_READY_MESSAGE}`);
      expect(state.hookActions).toContain('install');
      expect(state.hookActions).not.toContain('dispose');
      expect(installIndex).toBeGreaterThanOrEqual(0);
      expect(installIndex).toBeLessThan(readyIndex);
    } finally {
      await stopContentScript();
    }
  });

  it('disposes and never installs on a disabled platform', async () => {
    state.platformEnabled = false;
    await startContentScript();
    try {
      await vi.waitFor(() => {
        expect(state.events).toContain(`runtime:${SOCIAL_CAPTURE_READY_MESSAGE}`);
      });
      expect(state.hookActions).toEqual(['dispose']);
      expect(state.events.indexOf('hook:dispose')).toBeLessThan(
        state.events.indexOf(`runtime:${SOCIAL_CAPTURE_READY_MESSAGE}`),
      );
    } finally {
      await stopContentScript();
    }
  });

  it('disposes and never installs on an unsupported adapter', async () => {
    state.adapterCapabilities = { search: false, detail: false, comments: false };
    await startContentScript();
    try {
      await vi.waitFor(() => {
        expect(state.events).toContain(`runtime:${SOCIAL_CAPTURE_READY_MESSAGE}`);
      });
      expect(state.hookActions).toEqual(['dispose']);
    } finally {
      await stopContentScript();
    }
  });

  it('answers the content ping not-ready until the hook sync settles', async () => {
    state.platformEnabled = true;
    state.deferPlatformGet = true;
    let release!: () => void;
    state.platformGetGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    state.platformGetStarted = markStarted;

    await startContentScript();
    try {
      await started;
      const before = await sendRuntime({ type: CONTENT_PING_MESSAGE });
      expect(before).toMatchObject({ ready: false });
      expect((before as { url?: string }).url).toContain('/search?q=mug');
      expect(state.hookActions).not.toContain('install');

      release();
      await vi.waitFor(() => {
        expect(state.hookActions).toContain('install');
      });
      const after = await sendRuntime({ type: CONTENT_PING_MESSAGE });
      expect(after).toMatchObject({ ready: true });
    } finally {
      state.deferPlatformGet = false;
      release();
      await stopContentScript();
    }
  });

  it('posts dispose and removes the new listeners on invalidation', async () => {
    state.platformEnabled = true;
    await startContentScript();
    await vi.waitFor(() => {
      expect(state.hookActions).toContain('install');
    });

    await stopContentScript();
    expect(state.hookActions).toContain('dispose');
    expect(state.storageListeners).toHaveLength(0);
  });

  it('re-syncs and retries install on the MAIN-world ready handshake', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      await vi.waitFor(() => {
        expect(state.hookActions.filter((action) => action === 'install')).toHaveLength(1);
      });

      dispatchHookControl('ready');
      await vi.waitFor(() => {
        expect(state.hookActions.filter((action) => action === 'install')).toHaveLength(2);
      });
      expect(state.hookActions).not.toContain('dispose');
    } finally {
      await stopContentScript();
    }
  });

  it('disposes when the platform status table turns the platform off', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      await vi.waitFor(() => {
        expect(state.hookActions).toContain('install');
      });

      state.platformEnabled = false;
      emitPlatformStorageChange();
      await vi.waitFor(() => {
        expect(state.hookActions).toContain('dispose');
      });
      expect(state.hookActions.filter((action) => action === 'install')).toHaveLength(1);
    } finally {
      await stopContentScript();
    }
  });
});

describe('social content capture blocks', () => {
  it('reports one FORBIDDEN status and no batch for repeated 403 responses', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      dispatchObservation(1, 403);
      await vi.waitFor(() => {
        expect(contentStatusMessages()).toHaveLength(1);
      });
      expect(contentStatusMessages()[0]?.payload).toMatchObject({
        taskId: 'task-1',
        status: 'failed',
        errorCode: 'FORBIDDEN',
        message: expect.stringContaining('403'),
      });
      expect(state.acceptCalls).toBe(0);
      expect(dataBatches()).toHaveLength(0);

      dispatchObservation(2, 403);
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      expect(contentStatusMessages()).toHaveLength(1);
      expect(dataBatches()).toHaveLength(0);
    } finally {
      await stopContentScript();
    }
  });

  it('does not scroll a hidden page until a visibilitychange makes it visible', async () => {
    let hidden = false;
    const ownDescriptor = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    state.platformEnabled = true;
    await startContentScript();
    try {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => (hidden ? 'hidden' : 'visible'),
      });
      hidden = true;

      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 2 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(state.scrollCalls).toBe(0);

      hidden = false;
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.waitFor(() => {
        expect(state.scrollCalls).toBeGreaterThan(0);
      });
    } finally {
      if (ownDescriptor === undefined) {
        delete (document as unknown as { visibilityState?: DocumentVisibilityState })
          .visibilityState;
      } else {
        Object.defineProperty(document, 'visibilityState', ownDescriptor);
      }
      await stopContentScript();
    }
  });

  it('reports one anti-bot status and never scrolls a blocked page', async () => {
    state.platformEnabled = true;
    const originalBody = document.body.textContent;
    await startContentScript();
    try {
      document.body.textContent = 'Please verify you are human before continuing';
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 2 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      await vi.waitFor(() => {
        expect(contentStatusMessages()).toHaveLength(1);
      });
      expect(contentStatusMessages()[0]?.payload).toMatchObject({
        taskId: 'task-1',
        status: 'failed',
        errorCode: 'CAPTCHA',
      });
      expect(state.scrollCalls).toBe(0);
      expect(dataBatches()).toHaveLength(0);
    } finally {
      document.body.textContent = originalBody;
      await stopContentScript();
    }
  });

  it('drops a 200 that arrives after a blocked task', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 2 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      dispatchObservation(1, 403);
      await vi.waitFor(() => {
        expect(contentStatusMessages()).toHaveLength(1);
      });
      const callsAfterBlock = state.acceptCalls;

      dispatchObservation(2, 200);
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      expect(state.acceptCalls).toBe(callsAfterBlock);
      expect(contentStatusMessages()).toHaveLength(1);
      expect(dataBatches()).toHaveLength(0);
    } finally {
      await stopContentScript();
    }
  });

  it('does not complete or flush after a block during the final settle', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      await vi.waitFor(() => {
        expect(state.scrollCalls).toBeGreaterThan(0);
      });
      // The single search step settles for 300 ms and the final settle runs
      // for 400 ms; land this block in the final one.
      await new Promise((resolve) => {
        setTimeout(resolve, 350);
      });
      dispatchObservation(1, 403);
      await vi.waitFor(() => {
        expect(contentStatusMessages()).toHaveLength(1);
      });

      await new Promise((resolve) => {
        setTimeout(resolve, 600);
      });
      expect(
        state.sent.filter(
          (message) =>
            typeof message === 'object' &&
            message !== null &&
            (message as { type?: unknown }).type === SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
        ),
      ).toHaveLength(0);
      expect(dataBatches()).toHaveLength(0);
    } finally {
      await stopContentScript();
    }
  });

  it('ignores a 403 after a task already completed', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      await vi.waitFor(
        () => {
          expect(
            state.sent.some(
              (message) =>
                typeof message === 'object' &&
                message !== null &&
                (message as { type?: unknown }).type === SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
            ),
          ).toBe(true);
        },
        { timeout: 5_000 },
      );
      const statusesBefore = contentStatusMessages().length;

      dispatchObservation(1, 403);
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(contentStatusMessages()).toHaveLength(statusesBefore);
    } finally {
      await stopContentScript();
    }
  });

  it('stops a session on 429 and performs no scroll after the block', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        sessionId: 'session-1',
        subject: { type: 'keyword', id: 'keyword-1' },
        depth: 'posts_metrics_comments',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      await vi.waitFor(() => {
        expect(state.sessionControllers).toHaveLength(1);
        expect(state.scrollCalls).toBeGreaterThan(0);
      });

      dispatchObservation(1, 429);
      await vi.waitFor(() => {
        expect(state.sessionControllers[0]?.state()).toMatchObject({
          status: 'stopped',
          stopReason: 'anti-bot',
        });
      });
      const callsAfterBlock = state.scrollCalls;
      await new Promise((resolve) => {
        setTimeout(resolve, 350);
      });
      expect(state.scrollCalls).toBe(callsAfterBlock);
      expect(contentStatusMessages()).toHaveLength(0);
    } finally {
      await stopContentScript();
    }
  });

  it('does not treat post response text as an anti-bot page', async () => {
    state.platformEnabled = true;
    await startContentScript();
    try {
      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      // A normal feed page whose post payload happens to discuss access
      // denial must not be mistaken for a block page.
      dispatchObservation(1, 200, { text: 'Access denied when I opened the link' });
      await vi.waitFor(() => {
        expect(state.acceptCalls).toBeGreaterThan(0);
      });
      await new Promise((resolve) => {
        setTimeout(resolve, 50);
      });
      expect(contentStatusMessages()).toHaveLength(0);
    } finally {
      await stopContentScript();
    }
  });

  it('ignores block words in hydration JSON outside visible body text', async () => {
    state.platformEnabled = true;
    const originalHtml = document.body.innerHTML;
    const ownInnerText = Object.getOwnPropertyDescriptor(document.body, 'innerText');
    await startContentScript();
    try {
      document.body.innerHTML =
        '<div id="feed">Weekly product notes about mugs.</div>' +
        '<script type="application/json">{"error":"Access denied"}</script>';
      // jsdom has no innerText; this is the visible text a real browser would
      // compute, deliberately excluding the hydration script.
      Object.defineProperty(document.body, 'innerText', {
        configurable: true,
        get: () => 'Weekly product notes about mugs.',
      });

      const response = await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-1',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
      });
      expect(response).toMatchObject({ ok: true, armed: true });

      dispatchObservation(1, 200);
      await vi.waitFor(() => {
        expect(state.acceptCalls).toBeGreaterThan(0);
      });
      expect(contentStatusMessages()).toHaveLength(0);
    } finally {
      if (ownInnerText === undefined) {
        delete (document.body as unknown as { innerText?: string }).innerText;
      } else {
        Object.defineProperty(document.body, 'innerText', ownInnerText);
      }
      document.body.innerHTML = originalHtml;
      await stopContentScript();
    }
  });
});
