import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { FileKeySafeStorage, secretKeyFilePath } from '../../src/services/safe-storage.ts';

describe('FileKeySafeStorage', () => {
  let dataDir: string | undefined;

  afterEach(async () => {
    if (dataDir !== undefined) {
      await rm(dataDir, { recursive: true, force: true });
      dataDir = undefined;
    }
  });

  it('encrypts and decrypts values and persists the key with 0600 permissions', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-secret-'));
    const storage = await FileKeySafeStorage.loadOrCreate(dataDir);
    const encrypted = storage.encryptString('sk-test-secret');
    expect(encrypted.toString('utf8')).not.toContain('sk-test-secret');
    expect(storage.decryptString(encrypted)).toBe('sk-test-secret');
    const mode = (await stat(secretKeyFilePath(dataDir))).mode & 0o777;
    expect(mode).toBe(0o600);
    const reloaded = await FileKeySafeStorage.loadOrCreate(dataDir);
    expect(reloaded.decryptString(encrypted)).toBe('sk-test-secret');
  });

  it('fails authentication with a different key', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-secret-'));
    const first = await FileKeySafeStorage.loadOrCreate(dataDir);
    const otherDir = await mkdtemp(join(tmpdir(), 'openscout-secret-other-'));
    try {
      const second = await FileKeySafeStorage.loadOrCreate(otherDir);
      expect(() => second.decryptString(first.encryptString('value'))).toThrow();
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  });
});
