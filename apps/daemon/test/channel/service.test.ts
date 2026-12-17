import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { EXTENSION_STORE_URL, RECOMMENDED_EXTENSION_VERSION } from '@openscout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PairingManager } from '../../src/channel/pairing.ts';
import { createDesktopChannelService } from '../../src/channel/service.ts';
import { ChannelStateStore } from '../../src/channel/state-store.ts';

let root: string;
let pairing: PairingManager;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'pi-channel-service-'));
  pairing = new PairingManager({
    store: new ChannelStateStore(path.join(root, 'channel', 'state.json')),
    createId: () => 'request-1',
    createToken: () => 'a'.repeat(64),
  });
  await pairing.load();
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('createDesktopChannelService', () => {
  it('reports unpaired status and port', async () => {
    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: false, pending: false, port: 47831 }),
      revoke: () => pairing.revoke(),
    });

    await expect(service.getStatus()).resolves.toMatchObject({
      connected: false,
      installed: false,
      auth: 'unpaired',
      port: 47831,
    });
  });

  it('revokes through the wired callback and reports the result', async () => {
    const begin = pairing.beginPairing('a'.repeat(32), '0.1.0');
    if (begin.kind !== 'pending') throw new Error('expected pending');
    await pairing.respondToPairing('request-1', true);

    const revoke = vi.fn(async () => pairing.revoke());
    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: true, pending: false, port: 47831 }),
      revoke,
    });

    await expect(service.revokePairing()).resolves.toEqual({ revoked: true });
    expect(revoke).toHaveBeenCalledTimes(1);
    await expect(service.getStatus()).resolves.toMatchObject({ auth: 'unpaired' });
  });

  it('responds to a matching pairing request', async () => {
    const begin = pairing.beginPairing('a'.repeat(32), '0.1.0');
    if (begin.kind !== 'pending') throw new Error('expected pending');
    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: false, pending: true, port: 47831 }),
      revoke: () => pairing.revoke(),
    });

    await expect(service.getStatus()).resolves.toMatchObject({
      auth: 'pending',
      pendingRequest: {
        requestId: begin.request.requestId,
        extensionId: 'a'.repeat(32),
        extensionVersion: '0.1.0',
      },
    });

    await expect(
      service.respondToPairing({ requestId: 'request-1', approve: false }),
    ).resolves.toEqual({ ok: true });
    await expect(begin.decision).resolves.toEqual({ approved: false, reason: 'denied' });
  });

  it('reports the recommended extension version and store link', async () => {
    const begin = pairing.beginPairing('a'.repeat(32), '0.0.9');
    if (begin.kind !== 'pending') throw new Error('expected pending');
    await pairing.respondToPairing('request-1', true);

    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: true, pending: false, port: 47831 }),
      revoke: () => pairing.revoke(),
    });

    await expect(service.getStatus()).resolves.toMatchObject({
      extensionVersion: '0.0.9',
      recommendedVersion: RECOMMENDED_EXTENSION_VERSION,
      storeUrl: EXTENSION_STORE_URL,
      updateRecommended: true,
    });
  });

  it('does not flag an up-to-date extension', async () => {
    const begin = pairing.beginPairing('a'.repeat(32), RECOMMENDED_EXTENSION_VERSION);
    if (begin.kind !== 'pending') throw new Error('expected pending');
    await pairing.respondToPairing('request-1', true);

    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: true, pending: false, port: 47831 }),
      revoke: () => pairing.revoke(),
    });

    await expect(service.getStatus()).resolves.toMatchObject({ updateRecommended: false });
  });

  it('opens the store through the wired callback', async () => {
    const openStorePage = vi.fn(async () => true);
    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: false, pending: false, port: 47831 }),
      revoke: () => pairing.revoke(),
      openStorePage,
    });

    await expect(service.openStorePage()).resolves.toEqual({ ok: true });
    expect(openStorePage).toHaveBeenCalledTimes(1);
  });

  it('returns ok:false when no store opener is wired', async () => {
    const service = createDesktopChannelService({
      pairing,
      status: () => ({ connected: false, pending: false, port: 47831 }),
      revoke: () => pairing.revoke(),
    });

    await expect(service.openStorePage()).resolves.toEqual({ ok: false });
  });
});
