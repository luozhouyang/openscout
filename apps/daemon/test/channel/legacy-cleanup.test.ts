import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { cleanupLegacyNativeMessaging } from '../../src/channel/legacy-cleanup.ts';

let root: string | undefined;

afterEach(async () => {
  if (root !== undefined) {
    await rm(root, { recursive: true, force: true });
    root = undefined;
  }
});

async function exists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

const WINDOWS_KEYS = [
  'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.product_intelligence.host',
  'HKCU\\Software\\Chromium\\NativeMessagingHosts\\com.product_intelligence.host',
  'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.product_intelligence.host',
  'HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.product_intelligence.host',
];

describe('cleanupLegacyNativeMessaging', () => {
  it('removes macOS manifests and the old native-host directory', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pi-legacy-cleanup-'));
    const home = path.join(root, 'home');
    const userDataDir = path.join(root, 'user-data');
    const manifest = path.join(
      home,
      'Library',
      'Application Support',
      'Google',
      'Chrome',
      'NativeMessagingHosts',
      'com.product_intelligence.host.json',
    );
    const oldConfig = path.join(userDataDir, 'native-host', 'config.json');
    await mkdir(path.dirname(manifest), { recursive: true });
    await mkdir(path.dirname(oldConfig), { recursive: true });
    await writeFile(manifest, '{}');
    await writeFile(oldConfig, '{}');

    const result = await cleanupLegacyNativeMessaging({
      platform: 'darwin',
      home,
      userDataDir,
    });

    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.removedManifests).toEqual([manifest]);
    expect(result.removedUserData).toBe(true);
    await expect(exists(manifest)).resolves.toBe(false);
    await expect(exists(path.join(userDataDir, 'native-host'))).resolves.toBe(false);
  });

  it('reports success when no manifest or native-host directory exists', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pi-legacy-cleanup-missing-'));
    const home = path.join(root, 'home');
    const userDataDir = path.join(root, 'user-data');

    const result = await cleanupLegacyNativeMessaging({
      platform: 'darwin',
      home,
      userDataDir,
    });

    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.removedManifests).toEqual([]);
    expect(result.removedUserData).toBe(false);
  });

  it('reports failure when a manifest cannot be removed', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pi-legacy-cleanup-fail-'));
    const home = path.join(root, 'home');
    const userDataDir = path.join(root, 'user-data');
    const manifest = path.join(
      home,
      'Library',
      'Application Support',
      'Google',
      'Chrome',
      'NativeMessagingHosts',
      'com.product_intelligence.host.json',
    );
    await mkdir(path.dirname(manifest), { recursive: true });
    await writeFile(manifest, '{}');

    const rm = vi.fn(async (target: string) => {
      if (target === manifest) {
        throw new Error('EACCES: permission denied');
      }
    });

    const result = await cleanupLegacyNativeMessaging({
      platform: 'darwin',
      home,
      userDataDir,
      rm,
    });

    expect(result.ok).toBe(false);
    expect(result.removedManifests).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain('permission denied');
  });

  it('queries and deletes every Windows registry key', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pi-legacy-cleanup-win-'));
    const exec = vi.fn(async () => undefined);

    const result = await cleanupLegacyNativeMessaging({
      platform: 'win32',
      home: path.join(root, 'home'),
      userDataDir: path.join(root, 'user-data'),
      exec,
    });

    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.removedManifests).toEqual([]);
    for (const key of WINDOWS_KEYS) {
      expect(exec).toHaveBeenCalledWith('reg.exe', ['query', key]);
      expect(exec).toHaveBeenCalledWith('reg.exe', ['delete', key, '/f']);
    }
    expect(exec).toHaveBeenCalledTimes(WINDOWS_KEYS.length * 2);
  });

  it('reports failure when deleting an existing Windows key is denied', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pi-legacy-cleanup-win-deny-'));
    const exec = vi.fn(async (_file: string, args: string[]) => {
      if (args[0] === 'delete') {
        throw new Error('Access is denied.');
      }
    });

    const result = await cleanupLegacyNativeMessaging({
      platform: 'win32',
      home: path.join(root, 'home'),
      userDataDir: path.join(root, 'user-data'),
      exec,
    });

    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(WINDOWS_KEYS.length);
    expect(result.failures.every((failure) => failure.includes('Access is denied.'))).toBe(true);
  });

  it('treats a missing Windows key as a no-op success', async () => {
    root = await mkdtemp(path.join(tmpdir(), 'pi-legacy-cleanup-win-missing-'));
    const exec = vi.fn(async () => {
      throw new Error('unable to find the specified registry key');
    });

    const result = await cleanupLegacyNativeMessaging({
      platform: 'win32',
      home: path.join(root, 'home'),
      userDataDir: path.join(root, 'user-data'),
      exec,
    });

    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    for (const key of WINDOWS_KEYS) {
      expect(exec).toHaveBeenCalledWith('reg.exe', ['query', key]);
    }
    expect(exec).not.toHaveBeenCalledWith('reg.exe', ['delete', expect.any(String), '/f']);
  });
});
