import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ToolsetSettingsStore } from '../../src/services/toolset-settings-store.ts';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-toolset-settings-'));
  filePath = join(directory, 'toolset.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createStore(): ToolsetSettingsStore {
  return new ToolsetSettingsStore({ filePath });
}

describe('ToolsetSettingsStore', () => {
  it('defaults to the core toolset when the file is missing or corrupt', async () => {
    await expect(createStore().get()).resolves.toEqual({ toolset: 'core' });

    await writeFile(filePath, '{ broken', 'utf8');
    await expect(createStore().get()).resolves.toEqual({ toolset: 'core' });

    await writeFile(filePath, JSON.stringify({ toolset: 'everything' }), 'utf8');
    await expect(createStore().get()).resolves.toEqual({ toolset: 'core' });
  });

  it('persists the full toolset across store instances', async () => {
    await createStore().update({ toolset: 'full' });

    await expect(createStore().get()).resolves.toEqual({ toolset: 'full' });
    expect(JSON.parse(await readFile(filePath, 'utf8'))).toEqual({ toolset: 'full' });
  });

  it('serializes concurrent updates', async () => {
    const store = createStore();

    await Promise.all([store.update({ toolset: 'full' }), store.update({ toolset: 'core' })]);

    await expect(createStore().get()).resolves.toEqual({ toolset: 'core' });
  });
});
