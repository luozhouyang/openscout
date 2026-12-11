import type { AuthState } from '@product-scout/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ExtractionResult } from '../adapters/base/adapter';
import type { ExtensionState, InternalResponse } from '../messaging/internal';

import {
  SessionCaptureController,
  type SessionCaptureRequest,
  type SessionCaptureState,
} from './session-capture';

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

function fakeDocument(): Document {
  return {
    URL: 'https://www.etsy.com/search?q=mug',
    body: document.body,
  } as unknown as Document;
}

function harness(
  options: {
    pageType?: string;
    platform?: string;
    authState?: 'authenticated' | 'anonymous' | 'unknown' | undefined;
    data?: Raw[];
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
    document: fakeDocument(),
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
    for (const options of [{ pageType: 'listing' }, { platform: 'amazon' }]) {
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

  it('surfaces a start failure without collecting', async () => {
    const { controller, send } = harness();
    send.mockResolvedValueOnce({ ok: false, error: 'worker unavailable' });

    expect(await controller.start()).toBe(false);
    expect(controller.active).toBe(false);
  });
});
