import type { AuthState } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ExtractionResult } from '@product-scout/contracts';
import { adapterRegistry } from '../../../adapters/base/registry';
import { detectPage } from '../../../src/runtime/page/page-detector.ts';
import type { ExtensionState, InternalResponse } from '../../../messaging/internal.ts';

import {
  SessionCaptureController,
  type SessionCaptureRequest,
  type SessionCaptureState,
} from './session-capture.ts';

const SESSION_ID = 'session:00000000-0000-4000-8000-000000000000';
const NOW = '2026-12-11T00:00:00.000Z';

interface Raw {
  platform: string;
  externalId: string;
}

function raw(id: string): Raw {
  return { platform: 'etsy', externalId: id };
}

function extraction(data: Raw[]): ExtractionResult<Raw> {
  return {
    data,
    sourceUrl: 'https://www.etsy.com/search?q=mug',
    extractedAt: NOW,
    completeness: 0.9,
    warnings: ['search: missing image'],
  };
}

function fakeDocument(url = 'https://www.etsy.com/search?q=mug'): Document {
  return {
    URL: url,
    body: document.body,
  } as unknown as Document;
}

function harness(
  options: {
    pageType?: string;
    platform?: string;
    authState?: 'authenticated' | 'anonymous' | 'unknown' | undefined;
    data?: Raw[];
    retryDelays?: number[];
    documentUrl?: string;
  } = {},
) {
  const sent: SessionCaptureRequest[] = [];
  const states: SessionCaptureState[] = [];
  const current = { authState: options.authState as AuthState | undefined };
  const detection = {
    platform: options.platform ?? 'etsy',
    pageType: options.pageType ?? 'search',
  };
  const send = vi.fn(async (request: SessionCaptureRequest): Promise<InternalResponse> => {
    sent.push(request);
    return { ok: true, state: {} as ExtensionState };
  });
  const controller = new SessionCaptureController({
    document: fakeDocument(options.documentUrl),
    send,
    extract: vi.fn().mockResolvedValue(extraction(options.data ?? [raw('a'), raw('b')])),
    detect: () => ({
      ...detection,
      ...(current.authState === undefined ? {} : { authState: current.authState }),
    }),
    resolveTarget: () => document.body,
    onState: (state) => states.push(state),
    now: () => NOW,
    createSessionId: () => SESSION_ID,
    debounceMs: 100_000,
    appendRetryDelaysMs: options.retryDelays ?? [],
  });
  return {
    controller,
    sent,
    states,
    send,
    setAuthState: (authState: AuthState | undefined) => {
      current.authState = authState;
    },
  };
}

describe('SessionCaptureController', () => {
  it('starts a search session and sends ordered append batches', async () => {
    const { controller, sent, states } = harness({ authState: 'anonymous' });

    expect(await controller.start()).toBe(true);
    expect(sent[0]).toMatchObject({
      action: 'session.start',
      sessionId: SESSION_ID,
      platform: 'etsy',
      query: 'mug',
      url: 'https://www.etsy.com/search?q=mug',
      authState: 'anonymous',
    });
    expect(states[0]).toMatchObject({ active: true, count: 0 });

    await controller.collectNow();
    await vi.waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(sent[1]).toMatchObject({
      action: 'session.append',
      sessionId: SESSION_ID,
      batchIndex: 0,
      records: [raw('a'), raw('b')],
      warnings: ['search: missing image'],
      completeness: 0.9,
      authState: 'anonymous',
    });

    await controller.stop();
    expect(sent.at(-1)).toMatchObject({
      action: 'session.stop',
      sessionId: SESSION_ID,
    });
    expect(states.at(-1)).toEqual({ active: false, count: 2 });
    expect(controller.active).toBe(false);
  });

  it('extracts the Amazon k query parameter', async () => {
    const { controller, sent } = harness({
      platform: 'amazon',
      documentUrl: 'https://www.amazon.com/s?k=ceramic+mug&page=2',
    });

    expect(await controller.start()).toBe(true);
    expect(sent[0]).toMatchObject({
      platform: 'amazon',
      query: 'ceramic mug',
      url: 'https://www.amazon.com/s?k=ceramic+mug&page=2',
    });
    await controller.stop();
  });

  it('flushes queued append batches before the stop marker', async () => {
    const { controller, sent } = harness();

    await controller.start();
    await controller.collectNow();
    // Stop immediately: the extracted batch is queued but not yet sent.
    await controller.stop();

    expect(sent.map((request) => request.action)).toEqual([
      'session.start',
      'session.append',
      'session.stop',
    ]);
    expect(sent[1]).toMatchObject({ batchIndex: 0, records: [raw('a'), raw('b')] });
  });

  it('splits one extraction into batches of at most 100 records', async () => {
    const data = Array.from({ length: 150 }, (_, index) => raw(String(index)));
    const { controller, sent } = harness({ data });

    await controller.start();
    await controller.collectNow();
    await vi.waitFor(() => {
      expect(sent.filter((request) => request.action === 'session.append')).toHaveLength(2);
    });

    const appends = sent.filter((request) => request.action === 'session.append');
    expect(appends.map((request) => request.records.length)).toEqual([100, 50]);
    expect(appends.map((request) => request.batchIndex)).toEqual([0, 1]);
    await controller.stop();
  });

  it('stops on a detected login-state change with a stable code', async () => {
    const { controller, sent, states, setAuthState } = harness({ authState: 'anonymous' });
    await controller.start();

    // Simulate the page flipping to signed-in between start and the next batch.
    setAuthState('authenticated');

    await controller.collectNow();
    await vi.waitFor(() => {
      expect(sent.at(-1)?.action).toBe('session.stop');
    });
    expect(sent.at(-1)).toMatchObject({
      action: 'session.stop',
      sessionId: SESSION_ID,
      errorCode: 'AUTH_STATE_CHANGED',
    });
    expect(states.at(-1)).toMatchObject({ active: false, count: 0 });
  });

  it('refuses to start outside a supported search page', async () => {
    for (const options of [{ pageType: 'listing' }, { platform: 'walmart' }]) {
      const { controller, sent, states } = harness(options);
      expect(await controller.start()).toBe(false);
      expect(sent).toEqual([]);
      expect(states.at(-1)).toMatchObject({ active: false, errorCode: 'SESSION_UNSUPPORTED_PAGE' });
    }
  });

  it('does not start twice while a session is active', async () => {
    const { controller, send } = harness();
    await controller.start();
    expect(await controller.start()).toBe(false);
    expect(send.mock.calls.filter(([request]) => request.action === 'session.start')).toHaveLength(
      1,
    );
    await controller.stop();
  });

  it('surfaces a start failure without collecting and allows a retry', async () => {
    const { controller, sent, send } = harness();
    send.mockImplementationOnce(async (request) => {
      sent.push(request);
      return { ok: false, error: 'worker unavailable' };
    });

    expect(await controller.start()).toBe(false);
    expect(controller.active).toBe(false);

    expect(await controller.start()).toBe(true);
    expect(sent.filter((request) => request.action === 'session.start')).toHaveLength(2);
    await controller.stop();
  });

  it('does not count records that were never persisted and retries once transiently', async () => {
    const { controller, sent, states, send } = harness({ retryDelays: [0, 0] });
    await controller.start();
    send.mockImplementationOnce(async (request) => {
      sent.push(request);
      return { ok: false, error: 'worker unavailable' };
    });

    await controller.collectNow();
    await vi.waitFor(() => {
      expect(states.at(-1)?.count).toBe(2);
    });

    const appends = sent.filter((request) => request.action === 'session.append');
    expect(appends.map((request) => request.batchIndex)).toEqual([0, 0]);
    expect(controller.active).toBe(true);
    await controller.stop();
  });

  it('stops and surfaces an error when a batch cannot be persisted', async () => {
    const { controller, sent, states, send } = harness();
    await controller.start();
    send.mockImplementation(async (request) => {
      sent.push(request);
      return { ok: false, error: 'worker unavailable' };
    });

    await controller.collectNow();
    await vi.waitFor(() => {
      expect(states.at(-1)?.errorCode).toBe('SESSION_APPEND_FAILED');
    });

    expect(states.at(-1)).toMatchObject({ active: false, count: 0 });
    expect(controller.active).toBe(false);
    expect(sent.filter((request) => request.action === 'session.append')).toHaveLength(1);
  });

  it('stops without counting when the background reports a stopped or changed session', async () => {
    for (const code of ['SESSION_NOT_RUNNING', 'AUTH_STATE_CHANGED']) {
      const { controller, sent, states, send } = harness();
      await controller.start();
      send.mockResolvedValueOnce({ ok: false, code, error: 'session ended' });

      await controller.collectNow();
      await vi.waitFor(() => {
        expect(states.at(-1)?.errorCode).toBe(code);
      });

      expect(states.at(-1)).toMatchObject({ active: false, count: 0 });
      expect(sent.some((request) => request.action === 'session.stop')).toBe(false);
      expect(controller.active).toBe(false);
    }
  });

  it('awaits an in-flight start before stopping', async () => {
    const { controller, sent, send } = harness();
    let resolveStart!: (response: InternalResponse) => void;
    send.mockImplementationOnce((request) => {
      sent.push(request);
      return new Promise<InternalResponse>((resolve) => {
        resolveStart = resolve;
      });
    });

    const starting = controller.start();
    const stopping = controller.stop();
    await vi.waitFor(() => {
      expect(resolveStart).toBeDefined();
    });
    resolveStart({ ok: true, state: {} as ExtensionState });

    await expect(starting).resolves.toBe(true);
    await stopping;
    expect(sent.map((request) => request.action)).toEqual(['session.start', 'session.stop']);
    expect(controller.active).toBe(false);
  });

  it('ignores unknown login state but detects a same-URL DOM auth flip', async () => {
    document.body.innerHTML = `
      <div data-search-results><ul><li data-listing-id="1">card</li></ul></div>
      <a href="https://www.etsy.com/signin">Sign in</a>
    `;
    const sent: SessionCaptureRequest[] = [];
    const states: SessionCaptureState[] = [];
    const send = vi.fn(async (request: SessionCaptureRequest): Promise<InternalResponse> => {
      sent.push(request);
      return { ok: true, state: {} as ExtensionState };
    });
    const controller = new SessionCaptureController({
      document,
      send,
      extract: vi.fn(async () => {
        // Same URL, only the DOM header changes to signed-in.
        document.querySelector('a[href*="/signin"]')?.remove();
        const menu = document.createElement('div');
        menu.setAttribute('data-account-menu', '');
        document.body.append(menu);
        return extraction([raw('a')]);
      }),
      detect: () => {
        const current = detectPage(adapterRegistry, 'https://www.etsy.com/search?q=mug', document);
        return current === undefined
          ? undefined
          : {
              platform: current.page.platform,
              pageType: current.page.pageType,
              ...(current.page.authState === undefined
                ? {}
                : { authState: current.page.authState }),
            };
      },
      resolveTarget: () => document.querySelector('[data-search-results]'),
      onState: (state) => states.push(state),
      now: () => NOW,
      createSessionId: () => SESSION_ID,
      debounceMs: 100_000,
      appendRetryDelaysMs: [],
    });

    try {
      await controller.start();
      expect(sent[0]).toMatchObject({ authState: 'anonymous' });
      await controller.collectNow();
      await vi.waitFor(() => {
        expect(sent.at(-1)?.action).toBe('session.stop');
      });
      expect(sent.at(-1)).toMatchObject({ errorCode: 'AUTH_STATE_CHANGED' });
      expect(states.at(-1)).toMatchObject({ active: false, errorCode: 'AUTH_STATE_CHANGED' });
    } finally {
      document.body.innerHTML = '';
    }
  });

  it('treats unknown as transient rather than a scope change', async () => {
    const { controller, sent, setAuthState } = harness({ authState: 'anonymous' });
    await controller.start();
    setAuthState('unknown');

    await controller.collectNow();
    await vi.waitFor(() => {
      expect(sent.filter((request) => request.action === 'session.append')).toHaveLength(1);
    });
    expect(sent.some((request) => request.action === 'session.stop')).toBe(false);
    await controller.stop();
  });
});
