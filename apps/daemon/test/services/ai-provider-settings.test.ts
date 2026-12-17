import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  AiProviderSettingsStore,
  toProviderSettingsPort,
} from '../../src/services/ai-provider-settings.ts';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-ai-providers-'));
  filePath = join(directory, 'ai-providers.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function createStore(createId?: () => string): AiProviderSettingsStore {
  return new AiProviderSettingsStore({
    filePath,
    createId: createId ?? (() => 'generated-id'),
  });
}

describe('AiProviderSettingsStore', () => {
  it('lists an empty set when the file does not exist', async () => {
    const store = createStore();

    await expect(store.list()).resolves.toEqual([]);
    await expect(store.get('missing')).resolves.toBeUndefined();
  });

  it('creates a provider with defaults and a generated id', async () => {
    const store = createStore();

    const saved = await store.save({
      name: 'OpenAI',
      kind: 'openai',
      model: 'gpt-5.2',
      apiKey: 'sk-never-persisted',
    });

    expect(saved).toEqual({
      id: 'generated-id',
      name: 'OpenAI',
      kind: 'openai',
      model: 'gpt-5.2',
      enabled: true,
      hasApiKey: false,
    });
    await expect(store.list()).resolves.toEqual([saved]);
    await expect(store.get('generated-id')).resolves.toEqual(saved);
  });

  it('persists metadata across store instances and never writes the key', async () => {
    const first = createStore();
    await first.save({
      id: 'p1',
      name: 'Anthropic',
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      model: 'claude-sonnet-4-5',
      apiKey: 'sk-never-persisted',
    });

    const second = createStore();
    await expect(second.list()).resolves.toEqual([
      {
        id: 'p1',
        name: 'Anthropic',
        kind: 'anthropic',
        baseUrl: 'https://api.anthropic.com/v1',
        model: 'claude-sonnet-4-5',
        enabled: true,
        hasApiKey: false,
      },
    ]);

    const raw = await readFile(filePath, 'utf8');
    expect(raw).not.toContain('sk-never-persisted');
    expect(raw).not.toContain('apiKey');
    expect(JSON.parse(raw)).toEqual({
      version: 1,
      providers: [
        {
          id: 'p1',
          name: 'Anthropic',
          kind: 'anthropic',
          baseUrl: 'https://api.anthropic.com/v1',
          model: 'claude-sonnet-4-5',
          enabled: true,
        },
      ],
    });
  });

  it('never persists hasApiKey and normalizes a file value to false', async () => {
    const store = createStore();
    await store.save({ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5.2' });
    const raw = await readFile(filePath, 'utf8');
    expect(raw).not.toContain('hasApiKey');

    // An older or hand-edited file may contain a stale value; it must be ignored.
    const document = JSON.parse(raw) as { providers: Record<string, unknown>[] };
    document.providers[0] = { ...document.providers[0], hasApiKey: true };
    await writeFile(filePath, JSON.stringify(document), 'utf8');

    await expect(store.list()).resolves.toEqual([
      expect.objectContaining({ id: 'p1', hasApiKey: false }),
    ]);
    const updated = await store.save({
      id: 'p1',
      name: 'OpenAI',
      kind: 'openai',
      model: 'gpt-5.2',
    });
    expect(updated.hasApiKey).toBe(false);
    expect(await readFile(filePath, 'utf8')).not.toContain('hasApiKey');
  });

  it('preserves an omitted base URL on update', async () => {
    const store = createStore();
    await store.save({
      id: 'compat',
      name: 'Local',
      kind: 'openai_compatible',
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
    });

    const updated = await store.save({
      id: 'compat',
      name: 'Local',
      kind: 'openai_compatible',
      model: 'm2',
    });

    expect(updated).toMatchObject({
      id: 'compat',
      baseUrl: 'https://api.example.com/v1',
      model: 'm2',
    });
    await expect(store.get('compat')).resolves.toMatchObject({
      baseUrl: 'https://api.example.com/v1',
    });
  });

  it('serializes concurrent saves so no provider is lost', async () => {
    const store = createStore();
    const ids = Array.from({ length: 10 }, (_, index) => `p${index}`);

    await Promise.all(
      ids.map((id) => store.save({ id, name: id, kind: 'openai', model: 'gpt-5.2' })),
    );

    const providers = await store.list();
    expect(providers.map((provider) => provider.id).sort()).toEqual([...ids].sort());
  });

  it('updates an existing provider by id and preserves an omitted enabled flag', async () => {
    const store = createStore();
    await store.save({
      id: 'p1',
      name: 'OpenAI',
      kind: 'openai',
      model: 'gpt-5.2',
      enabled: false,
    });

    const updated = await store.save({
      id: 'p1',
      name: 'OpenAI (edited)',
      kind: 'openai',
      model: 'gpt-5.2-mini',
    });

    expect(updated).toMatchObject({
      id: 'p1',
      name: 'OpenAI (edited)',
      model: 'gpt-5.2-mini',
      enabled: false,
    });
    await expect(store.list()).resolves.toHaveLength(1);
  });

  it('honours an explicit enabled flag and normalizes an empty base URL', async () => {
    const store = createStore();

    const saved = await store.save({
      id: 'local',
      name: 'Local',
      kind: 'ollama',
      baseUrl: '   ',
      model: 'llama3',
      enabled: true,
    });

    expect(saved).toEqual({
      id: 'local',
      name: 'Local',
      kind: 'ollama',
      model: 'llama3',
      enabled: true,
      hasApiKey: false,
    });
  });

  it('rejects invalid input without exposing values', async () => {
    const store = createStore();

    const error = await store
      .save({
        name: '',
        kind: 'openai',
        model: 'gpt-5.2',
        apiKey: 'sk-must-not-appear',
      })
      .catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({ code: 'INVALID_INPUT', message: 'Invalid AI provider settings' });
    expect(JSON.stringify(error)).not.toContain('sk-must-not-appear');
  });

  it('refuses to read a corrupt file and never overwrites it', async () => {
    await writeFile(filePath, '{ broken', 'utf8');
    const store = createStore();

    await expect(store.list()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read AI provider settings',
    });
    await expect(
      store.save({ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5.2' }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    await expect(readFile(filePath, 'utf8')).resolves.toBe('{ broken');
  });

  it('rejects a document whose provider entries are invalid', async () => {
    await writeFile(
      filePath,
      JSON.stringify({ version: 1, providers: [{ id: 'p1', name: 'OpenAI' }] }),
      'utf8',
    );

    await expect(createStore().list()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read AI provider settings',
    });
  });

  it('adapts list/get to the provider service port with enriched hasApiKey', async () => {
    const store = createStore();
    await store.save({ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5.2' });
    await store.save({ id: 'p2', name: 'Local', kind: 'ollama', model: 'llama3' });
    const port = toProviderSettingsPort(store, { has: (key) => key === 'p1' });

    const listed = await port.listProviders();
    expect(listed.map((provider) => [provider.id, provider.hasApiKey])).toEqual([
      ['p1', true],
      ['p2', false],
    ]);
    await expect(port.getProvider('p1')).resolves.toMatchObject({ id: 'p1', hasApiKey: true });
    await expect(port.getProvider('missing')).resolves.toBeUndefined();
  });

  it('deletes a provider idempotently and persists the smaller list', async () => {
    const store = createStore();
    await store.save({ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5.2' });
    await store.save({ id: 'p2', name: 'Local', kind: 'ollama', model: 'llama3' });

    await expect(store.delete('p1')).resolves.toBe(true);
    await expect(store.get('p1')).resolves.toBeUndefined();
    await expect(createStore().list()).resolves.toMatchObject([{ id: 'p2' }]);

    await expect(store.delete('p1')).resolves.toBe(false);
    await expect(store.delete('missing')).resolves.toBe(false);
  });

  it('writes the metadata file with mode 0600 where the platform supports it', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const store = createStore();

    await store.save({ id: 'p1', name: 'OpenAI', kind: 'openai', model: 'gpt-5.2' });

    const info = await stat(filePath);
    expect(info.mode & 0o777).toBe(0o600);
  });
});
