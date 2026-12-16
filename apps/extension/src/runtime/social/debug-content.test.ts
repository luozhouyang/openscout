import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  SOCIAL_DEBUG_CAPTURE_STORAGE_KEY,
  SOCIAL_DEBUG_EXPORT_REQUEST,
  SOCIAL_DEBUG_STATUS_REQUEST,
} from '../../host/social/debug-capture.ts';

const NOW = '2026-12-12T00:00:00.000Z';

const state = vi.hoisted(() => ({
  listeners: [] as ((message: unknown, sender: unknown) => unknown)[],
  invalidated: [] as (() => void)[],
  storageListeners: [] as ((
    changes: Record<string, { newValue?: unknown }>,
    areaName: string,
  ) => void)[],
  sent: [] as unknown[],
  debugFlag: false,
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
    storage: {
      local: {
        get: async (key: string) => ({ [key]: state.debugFlag }),
        set: async (values: Record<string, unknown>) => {
          if (SOCIAL_DEBUG_CAPTURE_STORAGE_KEY in values) {
            state.debugFlag = values[SOCIAL_DEBUG_CAPTURE_STORAGE_KEY] === true;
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

vi.mock('./normalizer', () => ({
  createPageNormalizer: () => ({
    accept: async () => ({ posts: 0, comments: 0, warnings: [] }),
  }),
}));

vi.mock('./scroll', () => ({
  createJitteredScroller: () => ({
    step: async () => 'empty',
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

vi.mock('../messaging/social-capture', () => ({
  SocialCaptureQueue: class {
    async pendingCount(): Promise<number> {
      return 0;
    }
  },
}));

import socialContent from '../../../entrypoints/social-content.content.ts';

function dispatchObservation(body: unknown): void {
  window.dispatchEvent(
    new MessageEvent('message', {
      data: {
        observation: {
          url: new URL('https://www.reddit.com/svc/shreddit/search?q=mug'),
          status: 200,
          contentType: 'application/json',
          body,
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

function emitStorageChange(value: boolean): void {
  const changes = { [SOCIAL_DEBUG_CAPTURE_STORAGE_KEY]: { newValue: value } };
  for (const listener of state.storageListeners) {
    listener(changes, 'local');
  }
}

function stopContentScript(): void {
  for (const callback of state.invalidated.splice(0)) {
    callback();
  }
}

interface StatusResponse {
  ok: boolean;
  enabled: boolean;
  count: number;
  bytes: number;
  dropped: number;
}

interface ExportResponse {
  ok: boolean;
  platform: string;
  pageUrl: string;
  capturedAt: string;
  responses: { body: unknown }[];
  dropped: number;
}

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  state.listeners.length = 0;
  state.invalidated.length = 0;
  state.storageListeners.length = 0;
  state.sent.length = 0;
  state.debugFlag = false;
  window.history.replaceState({}, '', '/search?q=mug');
});

describe('social debug content recording', () => {
  it('records only while the storage flag is on and clears when disabled', async () => {
    await startContentScript();

    // The flag starts off: parsed observations are not buffered.
    dispatchObservation({ n: 1 });
    let status = (await sendRuntime({ type: SOCIAL_DEBUG_STATUS_REQUEST })) as StatusResponse;
    expect(status).toMatchObject({ ok: true, enabled: false, count: 0, bytes: 0, dropped: 0 });

    // Enable through storage.onChanged, then record one observation.
    emitStorageChange(true);
    dispatchObservation({ n: 2 });
    status = (await sendRuntime({ type: SOCIAL_DEBUG_STATUS_REQUEST })) as StatusResponse;
    expect(status.enabled).toBe(true);
    expect(status.count).toBe(1);
    expect(status.bytes).toBeGreaterThan(0);
    expect(status.dropped).toBe(0);

    let exported = (await sendRuntime({ type: SOCIAL_DEBUG_EXPORT_REQUEST })) as ExportResponse;
    expect(exported).toMatchObject({
      ok: true,
      platform: 'reddit',
      pageUrl: expect.stringContaining('/search?q=mug'),
      capturedAt: expect.any(String),
      dropped: 0,
    });
    expect(exported.responses).toHaveLength(1);
    expect(exported.responses[0]?.body).toEqual({ n: 2 });

    // Disabling clears entries and counters; late observations are ignored.
    emitStorageChange(false);
    dispatchObservation({ n: 3 });
    status = (await sendRuntime({ type: SOCIAL_DEBUG_STATUS_REQUEST })) as StatusResponse;
    expect(status).toMatchObject({ ok: true, enabled: false, count: 0, bytes: 0, dropped: 0 });

    exported = (await sendRuntime({ type: SOCIAL_DEBUG_EXPORT_REQUEST })) as ExportResponse;
    expect(exported.responses).toEqual([]);

    stopContentScript();
  });
});
