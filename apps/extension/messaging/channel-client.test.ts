import type { BusinessEnvelope, MessageEnvelope } from '@openscout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ChannelClient, type ChannelSocketLike, type ChannelTokenStore } from './channel-client.ts';

const TIMESTAMP = '2026-12-08T00:00:00.000Z';

class FakeSocket implements ChannelSocketLike {
  readonly sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readyState = 0;
  closeCode: number | undefined;

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number): void {
    this.closeCode = code;
    this.readyState = 3;
    this.onclose?.({ code: code ?? 1000, reason: '' } as CloseEvent);
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.(new Event('open'));
  }

  receive(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: '' } as CloseEvent);
  }
}

class MemoryTokenStore implements ChannelTokenStore {
  token: string | undefined;
  async read(): Promise<string | undefined> {
    return this.token;
  }
  async write(token: string): Promise<void> {
    this.token = token;
  }
  async clear(): Promise<void> {
    this.token = undefined;
  }
}

function envelope(): MessageEnvelope {
  return {
    id: 'message-1',
    version: '1',
    timestamp: TIMESTAMP,
    type: 'task.progress',
    source: 'extension',
    target: 'desktop',
    payload: { taskId: 'task-1', progress: 0.5 },
  };
}

let sockets: FakeSocket[];
let store: MemoryTokenStore;

beforeEach(() => {
  vi.useFakeTimers();
  sockets = [];
  store = new MemoryTokenStore();
});

afterEach(() => {
  vi.useRealTimers();
});

function createClient(health: Record<string, unknown> = {}): ChannelClient {
  return new ChannelClient({
    baseReconnectDelayMs: 10,
    maxReconnectDelayMs: 1_000,
    tokenStore: store,
    fetchHealth: async () => ({
      service: 'openscout',
      protocolVersion: 1,
      appVersion: '0.1.0',
      auth: 'unpaired',
      ...health,
    }),
    createSocket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
  });
}

describe('ChannelClient', () => {
  it('opens the socket and sends hello without a token on first use', async () => {
    const client = createClient();
    await client.connect();
    sockets[0]?.open();

    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toMatchObject({
      type: 'channel.hello',
      protocolVersion: 1,
    });
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}').token).toBeUndefined();
    client.disconnect();
  });

  it('stores the token from channel.paired and flushes the outbox after ready', async () => {
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    client.send(envelope());

    expect(sockets[0]?.sent).toHaveLength(1);
    sockets[0]?.receive({ type: 'channel.paired', protocolVersion: 1, token: 'a'.repeat(64) });

    await vi.waitFor(() => {
      expect(store.token).toBe('a'.repeat(64));
      expect(client.isReady).toBe(true);
      expect(sockets[0]?.sent).toHaveLength(2);
    });
    expect(JSON.parse(sockets[0]?.sent[1] ?? '{}')).toMatchObject({ type: 'task.progress' });
    client.disconnect();
  });

  it('sends the stored token on later connections', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect();
    sockets[0]?.open();

    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toMatchObject({ token: 'b'.repeat(64) });
    client.disconnect();
  });

  it('accepts a desktop range that overlaps its own protocol', async () => {
    const client = createClient({ protocolVersion: 2, minProtocolVersion: 1 });
    await client.connect();

    expect(client.status.status).toBe('connecting');
    expect(sockets).toHaveLength(1);
    client.disconnect();
  });

  it('refuses a desktop range above its own maximum', async () => {
    const client = createClient({ protocolVersion: 3, minProtocolVersion: 2 });
    await client.connect();

    expect(client.status.status).toBe('desktop-offline');
    expect(client.status.lastError).toContain('protocol');
    expect(sockets).toHaveLength(0);
    client.disconnect();
  });

  it('reports desktop-offline when health fails and retries with backoff', async () => {
    const client = new ChannelClient({
      baseReconnectDelayMs: 10,
      maxReconnectDelayMs: 1_000,
      tokenStore: store,
      fetchHealth: async () => {
        throw new Error('ECONNREFUSED');
      },
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });

    await client.connect();
    expect(client.status.status).toBe('desktop-offline');

    await vi.advanceTimersByTimeAsync(10);
    expect(sockets).toHaveLength(0);
    client.disconnect();
  });

  it('reports unauthorized on AUTH_FAILED and clears the stored token', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.error',
      code: 'AUTH_FAILED',
      message: 'Token rejected',
    });

    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
      expect(store.token).toBeUndefined();
    });
    client.disconnect();
  });

  it('reports unauthorized on a REVOKED error and does not reconnect', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.error',
      code: 'REVOKED',
      message: 'Authorization was revoked',
    });

    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
      expect(store.token).toBeUndefined();
    });
    // A terminal revoke must not schedule a reconnect.
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
    client.disconnect();
  });

  it('treats a 4004 close as a terminal revoke without reconnecting', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.serverClose(4004);

    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
      expect(store.token).toBeUndefined();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
    client.disconnect();
  });

  it('does not flush queued envelopes during the pairing window', async () => {
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    client.send(envelope());

    expect(sockets[0]?.sent).toHaveLength(1);
    sockets[0]?.receive({ type: 'channel.pairing', protocolVersion: 1, requestId: 'req-1' });

    expect(client.status.status).toBe('pairing');
    expect(client.isReady).toBe(false);
    expect(sockets[0]?.sent).toHaveLength(1);
    client.disconnect();
  });

  it('records features from ready frames and reports a seen flag', async () => {
    const client = createClient();
    const statuses: Array<{ status: string; features?: string[]; featuresSeen?: boolean }> = [];
    client.onStatus((status) => statuses.push(status));

    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({ type: 'channel.ready', protocolVersion: 1, features: ['collect.quick'] });
    await Promise.resolve();

    expect(statuses.at(-1)).toMatchObject({
      status: 'connected',
      features: ['collect.quick'],
      featuresSeen: true,
    });
    client.disconnect();
  });

  it('treats a ready frame without features as known incapable', async () => {
    const client = createClient();
    const statuses: Array<{ status: string; features?: string[]; featuresSeen?: boolean }> = [];
    client.onStatus((status) => statuses.push(status));

    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({ type: 'channel.ready', protocolVersion: 1 });
    await Promise.resolve();

    expect(statuses.at(-1)).toMatchObject({
      status: 'connected',
      features: [],
      featuresSeen: true,
    });
    client.disconnect();
  });

  it('records features from paired frames', async () => {
    const client = createClient();
    const statuses: Array<{ status: string; features?: string[]; featuresSeen?: boolean }> = [];
    client.onStatus((status) => statuses.push(status));

    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.paired',
      protocolVersion: 1,
      token: 'a'.repeat(64),
      features: ['collect.quick'],
    });
    await vi.waitFor(() => {
      expect(statuses.at(-1)).toMatchObject({
        status: 'connected',
        features: ['collect.quick'],
        featuresSeen: true,
      });
    });
    client.disconnect();
  });

  it('keeps known capability across transient status updates', async () => {
    const client = createClient();
    const statuses: Array<{ status: string; features?: string[]; featuresSeen?: boolean }> = [];
    client.onStatus((status) => statuses.push(status));

    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({ type: 'channel.ready', protocolVersion: 1, features: [] });
    await Promise.resolve();
    sockets[0]?.receive({ type: 'channel.pairing', protocolVersion: 1, requestId: 'r1' });
    await Promise.resolve();

    expect(statuses.at(-1)).toMatchObject({
      status: 'pairing',
      features: [],
      featuresSeen: true,
    });
    client.disconnect();
  });

  it('reconnects after AUTH_FAILED and sends hello without the cleared token', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.error',
      code: 'AUTH_FAILED',
      message: 'Token rejected',
    });

    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
      expect(store.token).toBeUndefined();
    });

    client.send(envelope());
    await client.connect();
    expect(sockets).toHaveLength(2);

    sockets[1]?.open();
    expect(JSON.parse(sockets[1]?.sent[0] ?? '{}')).toMatchObject({ type: 'channel.hello' });
    expect(JSON.parse(sockets[1]?.sent[0] ?? '{}').token).toBeUndefined();
    client.disconnect();
  });

  it('sends repair in hello only when requested', async () => {
    const client = createClient();
    await client.connect({ repair: true });
    sockets[0]?.open();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toMatchObject({
      type: 'channel.hello',
      repair: true,
    });
    client.disconnect();

    const plain = createClient();
    await plain.connect();
    sockets[1]?.open();
    expect(JSON.parse(sockets[1]?.sent[0] ?? '{}').repair).toBeUndefined();
    plain.disconnect();
  });

  it('keeps the repair intent while the desktop is offline and sends it on reconnect', async () => {
    let healthCalls = 0;
    const client = new ChannelClient({
      baseReconnectDelayMs: 10,
      maxReconnectDelayMs: 1_000,
      tokenStore: store,
      fetchHealth: async () => {
        healthCalls += 1;
        if (healthCalls === 1) {
          throw new Error('ECONNREFUSED');
        }
        return {
          service: 'openscout',
          protocolVersion: 1,
          appVersion: '0.1.0',
          auth: 'unpaired',
        };
      },
      createSocket: () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return socket;
      },
    });

    await client.connect({ repair: true });
    expect(client.status.status).toBe('desktop-offline');
    expect(sockets).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(10);
    expect(sockets).toHaveLength(1);
    sockets[0]?.open();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}')).toMatchObject({
      type: 'channel.hello',
      repair: true,
    });
    client.disconnect();
  });

  it.each([
    ['channel.paired', { type: 'channel.paired', protocolVersion: 1, token: 'c'.repeat(64) }],
    ['channel.ready', { type: 'channel.ready', protocolVersion: 1 }],
  ])('clears the repair intent after %s', async (_label, frame) => {
    const client = createClient();
    await client.connect({ repair: true });
    sockets[0]?.open();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}').repair).toBe(true);

    sockets[0]?.receive(frame);
    await vi.waitFor(() => {
      expect(client.isReady).toBe(true);
    });

    sockets[0]?.serverClose(1006);
    await vi.advanceTimersByTimeAsync(10);
    expect(sockets).toHaveLength(2);
    sockets[1]?.open();
    expect(JSON.parse(sockets[1]?.sent[0] ?? '{}').repair).toBeUndefined();
    client.disconnect();
  });

  it.each(['PAIRING_DENIED', 'RATE_LIMITED'])(
    'stops reconnecting and reports unauthorized on %s',
    async (code) => {
      const client = createClient();
      await client.connect({ repair: true });
      sockets[0]?.open();
      sockets[0]?.receive({ type: 'channel.error', code, message: 'Pairing refused' });

      await vi.waitFor(() => {
        expect(client.status.status).toBe('unauthorized');
        expect(client.status.lastError).toBe('Pairing refused');
      });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(1);

      // The intent is gone: a later manual connect is a normal hello again.
      await client.connect();
      expect(sockets).toHaveLength(2);
      sockets[1]?.open();
      expect(JSON.parse(sockets[1]?.sent[0] ?? '{}').repair).toBeUndefined();
      client.disconnect();
    },
  );

  it('reconnects once with repair when AUTH_FAILED races the repair request', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}').repair).toBeUndefined();

    // The hello is already on the wire when the user clicks "重新授权".
    await client.connect({ repair: true });
    expect(sockets).toHaveLength(1);

    sockets[0]?.receive({
      type: 'channel.error',
      code: 'AUTH_FAILED',
      message: 'Token rejected',
    });

    await vi.waitFor(() => {
      expect(sockets).toHaveLength(2);
    });
    sockets[1]?.open();
    expect(JSON.parse(sockets[1]?.sent[0] ?? '{}')).toMatchObject({
      type: 'channel.hello',
      repair: true,
      token: 'b'.repeat(64),
    });

    // An old desktop still rejects: terminal, and the token is forgotten.
    sockets[1]?.receive({
      type: 'channel.error',
      code: 'AUTH_FAILED',
      message: 'Token rejected',
    });
    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
      expect(store.token).toBeUndefined();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(2);
    client.disconnect();
  });

  it('does not reconnect when a repair hello still gets AUTH_FAILED', async () => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect({ repair: true });
    sockets[0]?.open();
    expect(JSON.parse(sockets[0]?.sent[0] ?? '{}').repair).toBe(true);

    sockets[0]?.receive({
      type: 'channel.error',
      code: 'AUTH_FAILED',
      message: 'Old desktop',
    });

    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
      expect(store.token).toBeUndefined();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
    client.disconnect();
  });

  it.each([
    [4001, true],
    [4003, false],
    [4009, false],
  ])('treats a %i close as a terminal authorization failure', async (code, forgetsToken) => {
    store.token = 'b'.repeat(64);
    const client = createClient();
    await client.connect({ repair: true });
    sockets[0]?.open();
    sockets[0]?.serverClose(code);

    await vi.waitFor(() => {
      expect(client.status.status).toBe('unauthorized');
    });
    if (forgetsToken) {
      await vi.waitFor(() => {
        expect(store.token).toBeUndefined();
      });
    } else {
      expect(store.token).toBe('b'.repeat(64));
    }
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sockets).toHaveLength(1);
    client.disconnect();
  });
});

describe('ChannelClient v2 BusinessEnvelope support', () => {
  const V2_FEATURES = ['task-execution-v2', 'result-batch-v2', 'checkpoint-sync-v1'];

  function v2Envelope(overrides: Partial<BusinessEnvelope> = {}): BusinessEnvelope {
    return {
      protocolVersion: 2,
      messageId: 'msg-1',
      messageType: 'task.pause',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      executionId: 'exec-1',
      timestamp: TIMESTAMP,
      payload: { commandId: 'cmd-1' },
      ...overrides,
    };
  }

  it('receives and dispatches v2 envelopes after ready feature negotiation', async () => {
    const client = createClient();
    const received: BusinessEnvelope[] = [];
    client.onExecutionEnvelope((envelope) => received.push(envelope));
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.ready',
      protocolVersion: 1,
      features: V2_FEATURES,
    });
    expect(client.isReady).toBe(true);

    sockets[0]?.receive(v2Envelope());
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      protocolVersion: 2,
      messageType: 'task.pause',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      executionId: 'exec-1',
    });
    client.disconnect();
  });

  it('drops inbound v2 envelopes when the feature was not negotiated', async () => {
    const client = createClient();
    const received: BusinessEnvelope[] = [];
    client.onExecutionEnvelope((envelope) => received.push(envelope));
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.ready',
      protocolVersion: 1,
      features: ['collect.quick'],
    });
    sockets[0]?.receive(v2Envelope());

    expect(received).toHaveLength(0);
    expect(client.status.lastError).toContain('negotiated');
    client.disconnect();
  });

  it('sends outbound v2 envelopes once task-execution-v2 is negotiated', async () => {
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.ready',
      protocolVersion: 1,
      features: V2_FEATURES,
    });

    client.send(
      v2Envelope({
        messageType: 'task.pause.ack',
        payload: { commandId: 'cmd-1', status: 'accepted' },
      }),
    );

    const sent = sockets[0]?.sent.map((frame) => JSON.parse(frame)) ?? [];
    expect(sent[1]).toMatchObject({
      protocolVersion: 2,
      messageType: 'task.pause.ack',
      taskId: 'task-1',
      attemptId: 'attempt-1',
      executionId: 'exec-1',
      payload: { commandId: 'cmd-1', status: 'accepted' },
    });
    client.disconnect();
  });

  it('queues outbound v2 envelopes before ready and flushes after negotiation', async () => {
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    client.send(
      v2Envelope({
        messageType: 'task.pause.ack',
        payload: { commandId: 'cmd-1', status: 'accepted' },
      }),
    );
    expect(sockets[0]?.sent).toHaveLength(1); // none before ready

    sockets[0]?.receive({
      type: 'channel.ready',
      protocolVersion: 1,
      features: V2_FEATURES,
    });
    const sent = sockets[0]?.sent.map((frame) => JSON.parse(frame)) ?? [];
    expect(sent[1]).toMatchObject({
      protocolVersion: 2,
      messageType: 'task.pause.ack',
      taskId: 'task-1',
    });
    client.disconnect();
  });

  it('drops outbound v2 envelopes without the negotiated feature', async () => {
    const client = createClient();
    await client.connect();
    sockets[0]?.open();
    sockets[0]?.receive({
      type: 'channel.ready',
      protocolVersion: 1,
      features: ['collect.quick'],
    });
    client.send(v2Envelope());

    expect(sockets[0]?.sent).toHaveLength(1); // only channel.hello
    expect(client.status.lastError).toContain('negotiated');
    client.disconnect();
  });
});
