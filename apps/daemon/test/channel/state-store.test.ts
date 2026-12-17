import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { ChannelStateStore, DEFAULT_CHANNEL_STATE } from '../../src/channel/state-store.ts';

let root: string | undefined;

afterEach(async () => {
  if (root !== undefined) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

async function createStore(): Promise<{ store: ChannelStateStore; filePath: string }> {
  root = await mkdtemp(path.join(tmpdir(), 'pi-channel-state-'));
  const filePath = path.join(root, 'channel', 'state.json');
  return { store: new ChannelStateStore(filePath), filePath };
}

describe('ChannelStateStore', () => {
  it('returns the default state when the file is missing', async () => {
    const { store } = await createStore();
    await expect(store.read()).resolves.toEqual(DEFAULT_CHANNEL_STATE);
  });

  it('writes 0600 state in a 0700 directory and reads it back', async () => {
    const { store, filePath } = await createStore();
    const state = {
      ...DEFAULT_CHANNEL_STATE,
      extensionId: 'a'.repeat(32),
      extensionVersion: '0.1.0',
      token: 'a'.repeat(64),
      pairedAt: '2026-12-08T00:00:00.000Z',
      lastSeenAt: '2026-12-08T00:00:00.000Z',
    };

    await store.write(state);

    expect((await stat(filePath)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(filePath))).mode & 0o777).toBe(0o700);
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({
      extensionId: 'a'.repeat(32),
      token: 'a'.repeat(64),
    });
  });

  it('merges partial updates without losing paired fields', async () => {
    const { store } = await createStore();
    await store.write({
      ...DEFAULT_CHANNEL_STATE,
      extensionId: 'a'.repeat(32),
      token: 'a'.repeat(64),
    });

    await store.update({ legacyCleanupVersion: 1 });

    await expect(store.read()).resolves.toMatchObject({
      extensionId: 'a'.repeat(32),
      token: 'a'.repeat(64),
      legacyCleanupVersion: 1,
    });
  });

  it('returns defaults and quarantines invalid JSON instead of throwing', async () => {
    const { store, filePath } = await createStore();
    await store.write({ ...DEFAULT_CHANNEL_STATE, token: 'a'.repeat(64) });
    await writeFile(filePath, '{ not json', 'utf8');

    await expect(store.read()).resolves.toEqual(DEFAULT_CHANNEL_STATE);

    const backups = (await readdir(path.dirname(filePath))).filter((name) =>
      name.startsWith('state.json.corrupt-'),
    );
    expect(backups).toHaveLength(1);
    expect(await readFile(path.join(path.dirname(filePath), backups[0] ?? ''), 'utf8')).toBe(
      '{ not json',
    );
  });

  it('returns defaults and quarantines a well-formed but invalid shape', async () => {
    const { store, filePath } = await createStore();
    await store.write(DEFAULT_CHANNEL_STATE);
    await writeFile(filePath, JSON.stringify({ version: 2 }), 'utf8');

    await expect(store.read()).resolves.toEqual(DEFAULT_CHANNEL_STATE);
    const backups = (await readdir(path.dirname(filePath))).filter((name) =>
      name.startsWith('state.json.corrupt-'),
    );
    expect(backups).toHaveLength(1);
  });

  it.skipIf(process.getuid?.() === 0)('still throws on a permission error', async () => {
    const { store, filePath } = await createStore();
    await store.write({ ...DEFAULT_CHANNEL_STATE, token: 'a'.repeat(64) });
    const { chmod } = await import('node:fs/promises');
    await chmod(filePath, 0o000);

    await expect(store.read()).rejects.toMatchObject({ code: 'INVALID_DATA' });

    // Restore so cleanup can remove the tree.
    await chmod(filePath, 0o600);
  });
});
