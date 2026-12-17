import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SecretStore, type SafeStorageLike } from '../../src/services/secret-store.ts';

let directory: string;
let filePath: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'pi-secrets-'));
  filePath = join(directory, 'secrets.json');
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

/**
 * Mirrors Electron's contract without touching the OS keyring: ciphertext is
 * `enc:<plaintext>` so a test can prove the file never stores the raw value.
 */
function fakeSafeStorage(available = true): SafeStorageLike {
  return {
    isEncryptionAvailable: () => available,
    encryptString: (value) => Buffer.from(`enc:${value}`, 'utf8'),
    decryptString: (buffer) => {
      const text = buffer.toString('utf8');
      if (!text.startsWith('enc:')) {
        throw new Error('decrypt failed');
      }
      return text.slice('enc:'.length);
    },
  };
}

function createStore(safeStorage: SafeStorageLike = fakeSafeStorage()): SecretStore {
  return new SecretStore({ filePath, safeStorage });
}

describe('SecretStore', () => {
  it('stores ciphertext, not plaintext', async () => {
    const store = createStore();

    await store.set('openai', 'sk-secret-value');

    const raw = await store.readRaw();
    expect(raw).not.toContain('sk-secret-value');
    expect(raw).toContain(Buffer.from('enc:sk-secret-value').toString('base64'));
    expect(JSON.parse(raw)).toEqual({
      version: 1,
      secrets: {
        openai: Buffer.from('enc:sk-secret-value').toString('base64'),
      },
    });
    await expect(store.get('openai')).resolves.toBe('sk-secret-value');
  });

  it('round-trips several keys and reports presence', async () => {
    const store = createStore();

    await store.set('openai', 'sk-openai');
    await store.set('anthropic', 'sk-ant');

    await expect(store.get('openai')).resolves.toBe('sk-openai');
    await expect(store.get('anthropic')).resolves.toBe('sk-ant');
    await expect(store.has('openai')).resolves.toBe(true);
    await expect(store.has('missing')).resolves.toBe(false);
  });

  it('returns undefined for a missing key', async () => {
    const store = createStore();

    await expect(store.get('missing')).resolves.toBeUndefined();
  });

  it('deletes a key and is a no-op when it is already absent', async () => {
    const store = createStore();
    await store.set('openai', 'sk-openai');

    await store.delete('openai');
    await expect(store.get('openai')).resolves.toBeUndefined();
    await expect(store.has('openai')).resolves.toBe(false);
    await expect(store.delete('openai')).resolves.toBeUndefined();
  });

  it('refuses to write when encryption is unavailable', async () => {
    const store = createStore(fakeSafeStorage(false));

    await expect(store.set('openai', 'sk-secret-value')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Secure storage is not available on this system',
    });
    await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('sanitizes corrupt JSON without exposing file contents', async () => {
    const store = createStore();
    await writeFile(filePath, '{"version":1,"secrets":{"openai":"sk-cipher-not-json"', 'utf8');

    const error = await store.get('openai').catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read stored credentials',
    });
    expect(JSON.stringify(error)).not.toContain('sk-cipher-not-json');
  });

  it('sanitizes a decryption failure and does not report the ciphertext', async () => {
    const store = createStore();
    await store.set('openai', 'sk-secret-value');
    const raw = await store.readRaw();
    await writeFile(
      filePath,
      raw.replace(
        Buffer.from('enc:sk-secret-value').toString('base64'),
        Buffer.from('not-an-encrypted-value').toString('base64'),
      ),
      'utf8',
    );

    const error = await store.get('openai').catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read stored credentials',
    });
    expect(JSON.stringify(error)).not.toContain('not-an-encrypted-value');
  });

  it('does not overwrite an unreadable file when setting a new secret', async () => {
    const store = createStore();
    await writeFile(filePath, 'not json', 'utf8');

    await expect(store.set('openai', 'sk-secret-value')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    await expect(readFile(filePath, 'utf8')).resolves.toBe('not json');
  });

  it('writes the secrets file with mode 0600 where the platform supports it', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const store = createStore();

    await store.set('openai', 'sk-secret-value');

    const info = await stat(filePath);
    expect(info.mode & 0o777).toBe(0o600);
  });

  it('rejects an empty key or value without writing', async () => {
    const store = createStore();

    await expect(store.set('  ', 'sk-secret')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(store.set('openai', '')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(stat(filePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('serializes concurrent writes so no entry is lost', async () => {
    const store = createStore();
    const keys = Array.from({ length: 12 }, (_, index) => `key-${index}`);

    await Promise.all(keys.map((key) => store.set(key, `value-${key}`)));

    const secrets = (JSON.parse(await store.readRaw()) as { secrets: Record<string, string> })
      .secrets;
    expect(Object.keys(secrets)).toHaveLength(keys.length);
    for (const key of keys) {
      await expect(store.get(key)).resolves.toBe(`value-${key}`);
    }
  });

  it('serializes concurrent sets and deletes without dropping survivors', async () => {
    const store = createStore();
    await store.set('stale', 'old');

    await Promise.all([
      store.delete('stale'),
      store.set('first', 'one'),
      store.set('second', 'two'),
      store.set('third', 'three'),
    ]);

    await expect(store.has('stale')).resolves.toBe(false);
    await expect(store.get('first')).resolves.toBe('one');
    await expect(store.get('second')).resolves.toBe('two');
    await expect(store.get('third')).resolves.toBe('three');
  });

  it('propagates a read failure as a sanitized error', async () => {
    const store = new SecretStore({
      filePath,
      safeStorage: fakeSafeStorage(),
      fs: {
        readFile: vi.fn(async () => {
          throw new Error('plaintext-looking cause');
        }),
        writeFile: vi.fn(),
        rename: vi.fn(),
        chmod: vi.fn(),
        mkdir: vi.fn(),
        unlink: vi.fn(),
      },
    });

    const error = await store.readRaw().catch((thrown: unknown) => thrown);

    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'Unable to read stored credentials',
    });
    expect(JSON.stringify(error)).not.toContain('plaintext-looking cause');
  });
});
