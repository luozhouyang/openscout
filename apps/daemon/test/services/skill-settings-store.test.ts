import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SkillSettingsStore } from '../../src/services/skill-settings-store.ts';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-skill-settings-'));
  filePath = join(directory, 'skill-settings.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createStore(): SkillSettingsStore {
  return new SkillSettingsStore({ filePath });
}

describe('SkillSettingsStore', () => {
  it('returns defaults when the file does not exist', async () => {
    const store = createStore();

    await expect(store.getSettings()).resolves.toEqual({
      version: 1,
      scanGlobal: true,
      roots: [],
      skills: {},
    });
  });

  it('falls back to defaults for a corrupt file', async () => {
    await writeFile(filePath, '{ broken', 'utf8');
    const store = createStore();

    await expect(store.getSettings()).resolves.toEqual({
      version: 1,
      scanGlobal: true,
      roots: [],
      skills: {},
    });
  });

  it('falls back to defaults for a document with the wrong version', async () => {
    await writeFile(
      filePath,
      JSON.stringify({ version: 2, scanGlobal: false, roots: [], skills: {} }),
      'utf8',
    );

    await expect(createStore().getSettings()).resolves.toMatchObject({
      version: 1,
      scanGlobal: true,
    });
  });

  it('persists a skill toggle across store instances', async () => {
    const first = createStore();
    await first.setEnabled('global:agents:foo', true);
    await first.setEnabled('builtin:product-discovery', false);

    const second = createStore();
    await expect(second.getSettings()).resolves.toEqual({
      version: 1,
      scanGlobal: true,
      roots: [],
      skills: {
        'global:agents:foo': { enabled: true },
        'builtin:product-discovery': { enabled: false },
      },
    });
  });

  it('persists scanGlobal and de-duplicated roots', async () => {
    const store = createStore();
    await store.setScanGlobal(false);
    await store.setRoots([' /a ', '/b', '/a', '  ']);

    await expect(createStore().getSettings()).resolves.toEqual({
      version: 1,
      scanGlobal: false,
      roots: ['/a', '/b'],
      skills: {},
    });
  });

  it('does not let a later mutation clobber an earlier one', async () => {
    const store = createStore();

    await Promise.all([
      store.setEnabled('a', true),
      store.setEnabled('b', true),
      store.setScanGlobal(false),
    ]);

    const settings = await createStore().getSettings();
    expect(settings.scanGlobal).toBe(false);
    expect(settings.skills).toEqual({ a: { enabled: true }, b: { enabled: true } });
  });

  it('writes the file with mode 0600 where the platform supports it', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const store = createStore();

    await store.setEnabled('a', true);

    const info = await stat(filePath);
    expect(info.mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toMatchObject({ version: 1 });
  });
});
