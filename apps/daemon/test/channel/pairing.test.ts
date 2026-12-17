import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PairingManager } from '../../src/channel/pairing.ts';
import { ChannelStateStore } from '../../src/channel/state-store.ts';

let root: string;
let manager: PairingManager;

const NOW = new Date('2026-12-08T00:00:00.000Z');

beforeEach(async () => {
  vi.useFakeTimers();
  root = await mkdtemp(path.join(tmpdir(), 'pi-pairing-'));
  manager = new PairingManager({
    store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
    now: () => NOW,
    createId: () => 'request-1',
    createToken: () => 'a'.repeat(64),
  });
  await manager.load();
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

describe('PairingManager', () => {
  it('reports unpaired on a fresh install', async () => {
    expect(manager.status()).toEqual({ auth: 'unpaired' });
    await expect(manager.authenticate('a'.repeat(32))).resolves.toEqual({ kind: 'unpaired' });
  });

  it('pairs after approval and authenticates the token later', async () => {
    const begin = manager.beginPairing('a'.repeat(32), '0.1.0');
    expect(begin.kind).toBe('pending');
    if (begin.kind !== 'pending') return;

    expect(await manager.respondToPairing('request-1', true)).toBe(true);

    await expect(begin.decision).resolves.toEqual({ approved: true, token: 'a'.repeat(64) });
    await expect(manager.authenticate('a'.repeat(32), 'a'.repeat(64))).resolves.toEqual({
      kind: 'ok',
    });
    await expect(manager.authenticate('a'.repeat(32), 'b'.repeat(64))).resolves.toEqual({
      kind: 'unauthorized',
    });
    await expect(manager.authenticate('b'.repeat(32), 'a'.repeat(64))).resolves.toEqual({
      kind: 'occupied',
      extensionId: 'a'.repeat(32),
    });
  });

  it('resolves denial without issuing a token', async () => {
    const begin = manager.beginPairing('a'.repeat(32), '0.1.0');
    if (begin.kind !== 'pending') throw new Error('expected pending');

    expect(await manager.respondToPairing('request-1', false)).toBe(true);
    await expect(begin.decision).resolves.toEqual({ approved: false, reason: 'denied' });
    expect(manager.status()).toEqual({ auth: 'unpaired' });
  });

  it('times out a pending approval after 60 seconds', async () => {
    const begin = manager.beginPairing('a'.repeat(32), '0.1.0');
    if (begin.kind !== 'pending') throw new Error('expected pending');

    await vi.advanceTimersByTimeAsync(60_000);
    await expect(begin.decision).resolves.toEqual({ approved: false, reason: 'timeout' });
  });

  it('rejects a second pending request and rate-limits repeated attempts', async () => {
    const first = manager.beginPairing('a'.repeat(32), '0.1.0');
    expect(first.kind).toBe('pending');
    expect(manager.beginPairing('b'.repeat(32), '0.1.0')).toEqual({ kind: 'busy' });

    if (first.kind !== 'pending') throw new Error('expected pending');
    await manager.respondToPairing('request-1', false);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const begin = manager.beginPairing('a'.repeat(32), '0.1.0');
      expect(begin.kind).toBe('pending');
      if (begin.kind === 'pending') {
        await manager.respondToPairing(begin.request.requestId, false);
      }
    }

    expect(manager.beginPairing('a'.repeat(32), '0.1.0')).toEqual({ kind: 'rate-limited' });
  });

  it('revokes the approved extension', async () => {
    const begin = manager.beginPairing('a'.repeat(32), '0.1.0');
    if (begin.kind !== 'pending') throw new Error('expected pending');
    await manager.respondToPairing('request-1', true);

    await expect(manager.revoke()).resolves.toBe(true);
    expect(manager.status()).toEqual({ auth: 'unpaired' });
    await expect(manager.authenticate('a'.repeat(32), 'a'.repeat(64))).resolves.toEqual({
      kind: 'unpaired',
    });
  });
});
