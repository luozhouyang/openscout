import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { MessageEnvelope } from '@openscout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';

import { PairingManager } from '../../src/channel/pairing.ts';
import { startChannelServer, type ChannelServer } from '../../src/ws/server.ts';
import { ChannelStateStore } from '../../src/channel/state-store.ts';

const EXTENSION_ID = 'a'.repeat(32);
const ORIGIN = `chrome-extension://${EXTENSION_ID}`;

let root: string;
let server: ChannelServer | undefined;
let pairing: PairingManager;
const received: MessageEnvelope[] = [];
// Sequential tokens so a re-pairing issues a token distinct from the old one.
const TOKENS = ['a'.repeat(64), 'b'.repeat(64), 'c'.repeat(64), 'd'.repeat(64)] as const;
let issuedTokens = 0;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pi-channel-server-'));
  received.length = 0;
  issuedTokens = 0;
  pairing = new PairingManager({
    store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
    createToken: () => {
      const token = TOKENS[issuedTokens];
      issuedTokens += 1;
      if (token === undefined) throw new Error('test ran out of tokens');
      return token;
    },
    pendingTimeoutMs: 5_000,
  });
  await pairing.load();
  server = await startChannelServer({
    port: 0,
    pairing,
    appVersion: '0.1.0',
    onEnvelope: (envelope) => {
      received.push(envelope);
    },
  });
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await rm(root, { recursive: true, force: true });
});

function openSocket(origin = ORIGIN): Promise<WebSocket> {
  const port = server?.port;
  if (port === undefined) throw new Error('server not started');
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin });
    socket.once('open', () => resolve(socket));
    socket.once('error', reject);
  });
}

function nextMessage(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve) => {
    socket.once('message', (data) => resolve(JSON.parse(data.toString())));
  });
}

function envelope(): MessageEnvelope {
  return {
    id: 'message-1',
    version: '1',
    timestamp: '2026-12-08T00:00:00.000Z',
    type: 'task.progress',
    source: 'extension',
    target: 'desktop',
    payload: { taskId: 'task-1', progress: 0.5 },
  };
}

describe('ChannelServer', () => {
  it('serves health without an origin and rejects a web origin', async () => {
    const ok = await fetch(`http://127.0.0.1:${server?.port}/health`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      service: 'openscout',
      protocolVersion: 1,
      auth: 'unpaired',
    });

    const blocked = await fetch(`http://127.0.0.1:${server?.port}/health`, {
      headers: { origin: 'https://evil.example' },
    });
    expect(blocked.status).toBe(403);
  });

  it('advertises the supported protocol range', async () => {
    const response = await fetch(`http://127.0.0.1:${server?.port}/health`);
    await expect(response.json()).resolves.toMatchObject({
      protocolVersion: 1,
      minProtocolVersion: 1,
    });
  });

  it('rejects a protocol outside the supported range', async () => {
    const socket = await openSocket();
    socket.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 2, extensionVersion: '0.1.0' }),
    );

    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: 'channel.error',
      code: 'PROTOCOL_MISMATCH',
    });
    await vi.waitFor(() => {
      expect(socket.readyState).toBe(WebSocket.CLOSED);
    });
  });

  it('rejects websocket connections without an extension origin', async () => {
    await expect(openSocket('https://evil.example')).rejects.toThrow();
  });

  it('pairs after approval, then accepts envelopes', async () => {
    const socket = await openSocket();
    const pairingMessage = nextMessage(socket);
    pairing.on('pairingRequest', (request: { requestId: string }) => {
      void pairing.respondToPairing(request.requestId, true);
    });

    socket.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
      }),
    );

    await expect(pairingMessage).resolves.toMatchObject({ type: 'channel.pairing' });
    await expect(nextMessage(socket)).resolves.toMatchObject({
      type: 'channel.paired',
      token: 'a'.repeat(64),
    });

    socket.send(JSON.stringify(envelope()));
    await vi.waitFor(() => {
      expect(received).toHaveLength(1);
    });
    expect(server?.connectionCount).toBe(1);
    socket.close();
  });

  it('advertises features on the first pairing and on reconnect', async () => {
    await server?.close();
    server = await startChannelServer({
      port: 0,
      pairing,
      appVersion: '0.1.0',
      features: ['collect.quick'],
      onEnvelope: () => undefined,
    });

    const socket = await openSocket();
    socket.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
      }),
    );

    const pairingMessage = await nextMessage(socket);
    expect(pairingMessage).toMatchObject({ type: 'channel.pairing' });
    const pending = pairing.pendingRequest;
    expect(pending).toBeDefined();
    await pairing.respondToPairing(pending!.requestId, true);

    const paired = await nextMessage(socket);
    expect(paired).toMatchObject({ type: 'channel.paired', features: ['collect.quick'] });
    socket.close();

    // A reconnecting extension authenticates with its token and gets
    // `channel.ready`, which must advertise the same features.
    const reconnect = await openSocket();
    reconnect.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'a'.repeat(64),
      }),
    );
    await expect(nextMessage(reconnect)).resolves.toMatchObject({
      type: 'channel.ready',
      features: ['collect.quick'],
    });
    reconnect.close();
  });

  it('lets a new extension replace a paired one after approval', async () => {
    const requests: { requestId: string; extensionId: string }[] = [];
    pairing.on('pairingRequest', (request: { requestId: string; extensionId: string }) => {
      requests.push(request);
    });

    const first = await openSocket();
    first.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(first); // pairing
    await pairing.respondToPairing(requests[0]!.requestId, true);
    await expect(nextMessage(first)).resolves.toMatchObject({ type: 'channel.paired' });

    const secondId = 'b'.repeat(32);
    const second = await openSocket(`chrome-extension://${secondId}`);
    second.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await expect(nextMessage(second)).resolves.toMatchObject({ type: 'channel.pairing' });
    expect(requests).toHaveLength(2);
    expect(requests[1]?.extensionId).toBe(secondId);

    await pairing.respondToPairing(requests[1]!.requestId, true);
    await expect(nextMessage(second)).resolves.toMatchObject({ type: 'channel.paired' });
    expect(pairing.status().extensionId).toBe(secondId);
  });

  it('authenticates a token on reconnect and enforces one active connection', async () => {
    const first = await openSocket();
    pairing.on('pairingRequest', (request: { requestId: string }) => {
      void pairing.respondToPairing(request.requestId, true);
    });
    first.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(first); // pairing
    await nextMessage(first); // paired

    const second = await openSocket();
    second.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'a'.repeat(64),
      }),
    );
    await expect(nextMessage(second)).resolves.toMatchObject({ type: 'channel.ready' });

    await vi.waitFor(() => {
      expect(first.readyState).toBe(WebSocket.CLOSED);
    });
    expect(server?.connectionCount).toBe(1);
    second.close();
  });

  it('closes an already-paired extension when the token is wrong', async () => {
    const socket = await openSocket();
    pairing.on('pairingRequest', (request: { requestId: string }) => {
      void pairing.respondToPairing(request.requestId, true);
    });
    socket.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(socket);
    await nextMessage(socket);

    const bad = await openSocket();
    bad.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'b'.repeat(64),
      }),
    );
    await expect(nextMessage(bad)).resolves.toMatchObject({
      type: 'channel.error',
      code: 'AUTH_FAILED',
    });
  });

  it('re-pairs the same extension on a repair request with a wrong token', async () => {
    const first = await openSocket();
    first.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(first); // pairing
    const initial = pairing.pendingRequest;
    expect(initial).toBeDefined();
    await pairing.respondToPairing(initial!.requestId, true);
    await expect(nextMessage(first)).resolves.toMatchObject({
      type: 'channel.paired',
      token: 'a'.repeat(64),
    });

    const repair = await openSocket();
    repair.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'f'.repeat(64),
        repair: true,
      }),
    );
    await expect(nextMessage(repair)).resolves.toMatchObject({ type: 'channel.pairing' });
    const pending = pairing.pendingRequest;
    expect(pending?.extensionId).toBe(EXTENSION_ID);
    await pairing.respondToPairing(pending!.requestId, true);
    await expect(nextMessage(repair)).resolves.toMatchObject({
      type: 'channel.paired',
      token: 'b'.repeat(64),
    });

    const reconnect = await openSocket();
    reconnect.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'b'.repeat(64),
      }),
    );
    await expect(nextMessage(reconnect)).resolves.toMatchObject({ type: 'channel.ready' });
    reconnect.close();
  });

  it('re-pairs the same extension on a repair request without a token', async () => {
    const first = await openSocket();
    first.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(first); // pairing
    const initial = pairing.pendingRequest;
    expect(initial).toBeDefined();
    await pairing.respondToPairing(initial!.requestId, true);
    await expect(nextMessage(first)).resolves.toMatchObject({
      type: 'channel.paired',
      token: 'a'.repeat(64),
    });

    const repair = await openSocket();
    repair.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        repair: true,
      }),
    );
    await expect(nextMessage(repair)).resolves.toMatchObject({ type: 'channel.pairing' });
    const pending = pairing.pendingRequest;
    await pairing.respondToPairing(pending!.requestId, true);
    await expect(nextMessage(repair)).resolves.toMatchObject({
      type: 'channel.paired',
      token: 'b'.repeat(64),
    });
    repair.close();
  });

  it('keeps the old pairing when a repair request is denied', async () => {
    const first = await openSocket();
    first.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(first); // pairing
    const initial = pairing.pendingRequest;
    expect(initial).toBeDefined();
    await pairing.respondToPairing(initial!.requestId, true);
    await expect(nextMessage(first)).resolves.toMatchObject({
      type: 'channel.paired',
      token: 'a'.repeat(64),
    });
    first.close();

    const repair = await openSocket();
    const closed = new Promise<number>((resolve) => {
      repair.once('close', (code) => resolve(code));
    });
    repair.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'f'.repeat(64),
        repair: true,
      }),
    );
    await expect(nextMessage(repair)).resolves.toMatchObject({ type: 'channel.pairing' });
    const pending = pairing.pendingRequest;
    await pairing.respondToPairing(pending!.requestId, false);
    await expect(nextMessage(repair)).resolves.toMatchObject({
      type: 'channel.error',
      code: 'PAIRING_DENIED',
    });
    await expect(closed).resolves.toBe(4003);

    const reconnect = await openSocket();
    reconnect.send(
      JSON.stringify({
        type: 'channel.hello',
        protocolVersion: 1,
        extensionVersion: '0.1.0',
        token: 'a'.repeat(64),
      }),
    );
    await expect(nextMessage(reconnect)).resolves.toMatchObject({ type: 'channel.ready' });
    reconnect.close();
  });

  it('sends envelopes only to the authenticated socket', async () => {
    expect(server?.send(envelope())).toBe(0);
  });

  it('disconnects the authenticated socket on demand with a REVOKED frame and 4004', async () => {
    const onDisconnect = vi.fn();
    const onStatusChanged = vi.fn();
    await server?.close();
    server = await startChannelServer({
      port: 0,
      pairing,
      appVersion: '0.1.0',
      onEnvelope: () => undefined,
      onDisconnect,
      onStatusChanged,
    });

    const socket = await openSocket();
    pairing.on('pairingRequest', (request: { requestId: string }) => {
      void pairing.respondToPairing(request.requestId, true);
    });
    const closed = new Promise<number>((resolve) => {
      socket.once('close', (code) => resolve(code));
    });
    socket.send(
      JSON.stringify({ type: 'channel.hello', protocolVersion: 1, extensionVersion: '0.1.0' }),
    );
    await nextMessage(socket); // pairing
    await nextMessage(socket); // paired
    await vi.waitFor(() => {
      expect(server?.getStatus().connected).toBe(true);
    });

    const revokedFrame = nextMessage(socket);
    onStatusChanged.mockClear();
    expect(server?.disconnectActive()).toBe(true);

    await expect(revokedFrame).resolves.toEqual({
      type: 'channel.error',
      code: 'REVOKED',
      message: 'Authorization was revoked',
    });
    await expect(closed).resolves.toBe(4004);
    expect(server?.getStatus().connected).toBe(false);
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(onStatusChanged).toHaveBeenCalledTimes(1);
    // Nothing left to disconnect.
    expect(server?.disconnectActive()).toBe(false);
  });

  it('keeps the newest socket when an older authentication resolves late', async () => {
    const settle: Array<() => void> = [];
    const slowPairing = {
      status: () => ({ auth: 'paired' as const, extensionId: EXTENSION_ID }),
      get pendingRequest() {
        return undefined;
      },
      authenticate: () =>
        new Promise((resolve) => {
          settle.push(() => resolve({ kind: 'ok' }));
        }),
    } as unknown as PairingManager;

    await server?.close();
    server = await startChannelServer({
      port: 0,
      pairing: slowPairing,
      appVersion: '0.1.0',
      onEnvelope: () => undefined,
    });

    const hello = JSON.stringify({
      type: 'channel.hello',
      protocolVersion: 1,
      extensionVersion: '0.1.0',
      token: 'a'.repeat(64),
    });

    const older = await openSocket();
    older.send(hello);
    await vi.waitFor(() => {
      expect(settle).toHaveLength(1);
    });

    const newer = await openSocket();
    newer.send(hello);
    await vi.waitFor(() => {
      expect(settle).toHaveLength(2);
    });

    const olderClosed = new Promise<number>((resolve) => {
      older.once('close', (code) => resolve(code));
    });

    // The newer socket authenticates first, then the older one resolves late.
    settle[1]?.();
    await vi.waitFor(() => {
      expect(server?.getStatus().connected).toBe(true);
    });
    settle[0]?.();

    await expect(olderClosed).resolves.toBe(4000);
    expect(newer.readyState).toBe(WebSocket.OPEN);
    newer.close();
  });
});
