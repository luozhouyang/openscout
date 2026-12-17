import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const APP_NAME = 'OpenScout';
export const DAEMON_VERSION = '0.2.0';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 47831;

export interface DaemonConfig {
  host: string;
  port: number;
  dataDir: string;
  webDir: string;
  openBrowser: boolean;
}

export function defaultUserDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', APP_NAME);
  }
  if (platform === 'win32') {
    const appData = env.APPDATA ?? join(home, 'AppData', 'Roaming');
    return join(appData, APP_NAME);
  }
  const xdg = env.XDG_DATA_HOME ?? join(home, '.local', 'share');
  return join(xdg, 'openscout');
}

export function defaultWebDir(moduleUrl: string = import.meta.url): string {
  // apps/daemon/src/config.ts -> apps/web/dist
  return resolve(dirname(fileURLToPath(moduleUrl)), '..', '..', 'web', 'dist');
}

export function findRepoRoot(
  start: string = fileURLToPath(new URL('.', import.meta.url)),
): string | undefined {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = resolve(current, '..');
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

export function parsePort(value: string | undefined, fallback: number = DEFAULT_PORT): number {
  if (value === undefined || value.trim() === '') {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65_535) {
    throw new Error(`Invalid port: ${value}`);
  }
  return parsed;
}
