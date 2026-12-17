import { execFile } from 'node:child_process';
import { rm as rmFs, stat as statFs } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const MANIFEST_NAME = 'com.product_intelligence.host.json';
const REGISTRY_HOST = 'com.product_intelligence.host';

const MACOS_BROWSERS = [
  ['Library', 'Application Support', 'Google', 'Chrome'],
  ['Library', 'Application Support', 'Chromium'],
  ['Library', 'Application Support', 'Microsoft Edge'],
  ['Library', 'Application Support', 'BraveSoftware', 'Brave-Browser'],
] as const;

const LINUX_BROWSERS = [
  ['.config', 'google-chrome'],
  ['.config', 'chromium'],
  ['.config', 'microsoft-edge'],
  ['.config', 'BraveSoftware', 'Brave-Browser'],
] as const;

const WINDOWS_REGISTRY_ROOTS = [
  ['Software', 'Google', 'Chrome'],
  ['Software', 'Chromium'],
  ['Software', 'Microsoft', 'Edge'],
  ['Software', 'BraveSoftware', 'Brave-Browser'],
] as const;

export type ExecFn = (file: string, args: string[]) => Promise<void>;
export type StatFn = (target: string) => Promise<void>;
export type RmFn = (
  target: string,
  options: { recursive?: boolean; force?: boolean },
) => Promise<void>;

export interface LegacyCleanupOptions {
  userDataDir: string;
  platform?: NodeJS.Platform;
  home?: string;
  exec?: ExecFn;
  stat?: StatFn;
  rm?: RmFn;
}

export interface LegacyCleanupResult {
  /** False when any removal step failed; the marker must stay at 0 then. */
  ok: boolean;
  /** Human-readable descriptions of every failed removal step. */
  failures: string[];
  removedManifests: string[];
  removedUserData: boolean;
}

function defaultExec(file: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { windowsHide: true }, (error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}

const defaultStat: StatFn = async (target) => {
  await statFs(target);
};
const defaultRm: RmFn = (target, options) => rmFs(target, options);

function isMissingError(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT';
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function cleanupLegacyNativeMessaging(
  options: LegacyCleanupOptions,
): Promise<LegacyCleanupResult> {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const exec = options.exec ?? defaultExec;
  const stat = options.stat ?? defaultStat;
  const rm = options.rm ?? defaultRm;
  const removedManifests: string[] = [];
  const failures: string[] = [];

  if (platform === 'win32') {
    for (const root of WINDOWS_REGISTRY_ROOTS) {
      const key = ['HKCU', ...root, 'NativeMessagingHosts', REGISTRY_HOST].join('\\');
      // Query first so a missing key is a no-op success, never a delete failure.
      try {
        await exec('reg.exe', ['query', key]);
      } catch {
        continue;
      }
      try {
        await exec('reg.exe', ['delete', key, '/f']);
      } catch (error) {
        failures.push(`failed to delete registry key ${key}: ${describeError(error)}`);
      }
    }
  } else {
    const roots = platform === 'darwin' ? MACOS_BROWSERS : LINUX_BROWSERS;
    for (const root of roots) {
      const manifestPath = path.join(home, ...root, 'NativeMessagingHosts', MANIFEST_NAME);
      try {
        await stat(manifestPath);
      } catch (error) {
        if (isMissingError(error)) {
          continue;
        }
        failures.push(`failed to inspect ${manifestPath}: ${describeError(error)}`);
        continue;
      }
      try {
        await rm(manifestPath, { force: true });
        removedManifests.push(manifestPath);
      } catch (error) {
        failures.push(`failed to remove ${manifestPath}: ${describeError(error)}`);
      }
    }
  }

  let removedUserData = false;
  const nativeHostDir = path.join(options.userDataDir, 'native-host');
  try {
    await stat(nativeHostDir);
  } catch (error) {
    if (isMissingError(error)) {
      return { ok: failures.length === 0, failures, removedManifests, removedUserData: false };
    }
    failures.push(`failed to inspect ${nativeHostDir}: ${describeError(error)}`);
    return { ok: false, failures, removedManifests, removedUserData: false };
  }

  try {
    await rm(nativeHostDir, { recursive: true, force: true });
    removedUserData = true;
  } catch (error) {
    failures.push(`failed to remove ${nativeHostDir}: ${describeError(error)}`);
    removedUserData = false;
  }

  return { ok: failures.length === 0, failures, removedManifests, removedUserData };
}
