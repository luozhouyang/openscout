import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { WindowSettingsStore } from '../../src/services/window-settings-store.ts';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-window-settings-'));
  filePath = join(directory, 'window-settings.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createStore(): WindowSettingsStore {
  return new WindowSettingsStore({ filePath });
}

describe('WindowSettingsStore', () => {
  it('returns defaults when the file does not exist', async () => {
    await expect(createStore().get()).resolves.toEqual({
      version: 1,
      closeToTray: true,
      trayHintShown: false,
    });
  });

  it('falls back to defaults for a corrupt file', async () => {
    await writeFile(filePath, '{ broken', 'utf8');

    await expect(createStore().get()).resolves.toEqual({
      version: 1,
      closeToTray: true,
      trayHintShown: false,
    });
  });

  it('falls back to defaults when a field has the wrong type', async () => {
    await writeFile(
      filePath,
      JSON.stringify({ version: 1, closeToTray: 'yes', trayHintShown: false }),
      'utf8',
    );

    await expect(createStore().get()).resolves.toEqual({
      version: 1,
      closeToTray: true,
      trayHintShown: false,
    });
  });

  it('persists closeToTray and keeps trayHintShown untouched', async () => {
    const store = createStore();
    await store.update({ trayHintShown: true });

    await expect(store.update({ closeToTray: false })).resolves.toEqual({
      version: 1,
      closeToTray: false,
      trayHintShown: true,
    });

    await expect(createStore().get()).resolves.toEqual({
      version: 1,
      closeToTray: false,
      trayHintShown: true,
    });
  });

  it('writes the file atomically with mode 0600', async () => {
    const store = createStore();
    await store.update({ closeToTray: false });

    const mode = (await stat(filePath)).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({
      version: 1,
      closeToTray: false,
      trayHintShown: false,
    });
  });

  it('serializes concurrent updates instead of losing one', async () => {
    const store = createStore();

    await Promise.all([
      store.update({ closeToTray: false }),
      store.update({ trayHintShown: true }),
    ]);

    await expect(store.get()).resolves.toEqual({
      version: 1,
      closeToTray: false,
      trayHintShown: true,
    });
  });
});
