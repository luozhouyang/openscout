import type { SocialCaptureBatchPayload, SocialCaptureRecord } from '@product-scout/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SOCIAL_CAPTURE_ARM_MESSAGE } from '../social/bridge.ts';
import { SOCIAL_CAPTURE_CONTENT_BATCH_MESSAGE } from '../social/session-wiring.ts';

const NOW = '2026-12-12T00:00:00.000Z';

const state = vi.hoisted(() => ({
  listeners: [] as ((message: unknown, sender: unknown) => unknown)[],
  invalidated: [] as (() => void)[],
  sent: [] as unknown[],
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
  },
}));

vi.mock('../social/adapters/registry', () => {
  const adapter = {
    platform: 'reddit',
    version: 'test',
    capabilities: { search: true, detail: true, comments: true },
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

vi.mock('../social/normalizer', () => ({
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

vi.mock('../social/scroll', () => ({
  createJitteredScroller: () => ({
    step: async () => 'empty',
    pauseForUserInput: () => undefined,
    isPaused: () => false,
  }),
}));

vi.mock('../social/bridge', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../social/bridge')>();
  return {
    ...actual,
    parseHookMessage: (event: { data?: { observation?: unknown } }) => event.data?.observation,
  };
});

vi.mock('../messaging/social-capture', () => {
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

import socialContent from '../entrypoints/social-content.content.ts';

function dispatchObservation(n: number): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        observation: {
          url: new URL('https://api.example.com/response'),
          status: 200,
          contentType: 'application/json',
          body: { n },
          capturedAt: NOW,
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

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  state.listeners.length = 0;
  state.invalidated.length = 0;
  state.sent.length = 0;
  state.pending.length = 0;
  state.acceptCalls = 0;
  state.neverClears = false;
  state.blockNextDrain = false;
  state.drainStarted = undefined;
  state.drainGate = undefined;
  state.nextBatch = 0;
  window.history.replaceState({}, '', '/search?q=mug');
});

describe('social content reset sequencing', () => {
  it('clears pre-arm records first and sends a gated post-arm record after the clear', async () => {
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
      expect(forwarded.map((entry) => entry.externalId)).toEqual(['post-2']);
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

      await sendRuntime({
        type: SOCIAL_CAPTURE_ARM_MESSAGE,
        taskId: 'task-a',
        depth: 'posts',
        caps: { maxItems: 5, maxComments: 5, maxPages: 1 },
        phase: 'search',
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
