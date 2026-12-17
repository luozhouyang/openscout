import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface DaemonState {
  pid: number;
  host: string;
  port: number;
  url: string;
  authUrl: string;
  dataDir: string;
  startedAt: string;
}

export function defaultUserDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'OpenScout');
  }
  if (platform === 'win32') {
    return join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'OpenScout');
  }
  return join(env.XDG_DATA_HOME ?? join(home, '.local', 'share'), 'openscout');
}

export function stateFilePath(dataDir: string): string {
  return join(dataDir, 'daemon', 'state.json');
}

function isState(value: unknown): value is DaemonState {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r['pid'] === 'number' &&
    typeof r['host'] === 'string' &&
    typeof r['port'] === 'number' &&
    typeof r['url'] === 'string' &&
    typeof r['authUrl'] === 'string' &&
    typeof r['dataDir'] === 'string' &&
    typeof r['startedAt'] === 'string'
  );
}

export function readDaemonState(dataDir: string): DaemonState | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(stateFilePath(dataDir), 'utf8'));
    return isState(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function resolveDaemonBinPath(moduleUrl: string = import.meta.url): string {
  return resolve(dirname(fileURLToPath(moduleUrl)), '..', '..', 'daemon', 'bin', 'openscout.mjs');
}

export function resolveTrayIconPath(
  fileName = 'trayTemplate.png',
  moduleUrl: string = import.meta.url,
): string {
  return resolve(dirname(fileURLToPath(moduleUrl)), '..', 'resources', 'tray', fileName);
}

function isExecutableFile(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isFile();
  } catch {
    return false;
  }
}

function findNodeInPath(env: NodeJS.ProcessEnv): string | undefined {
  const pathValue = env.PATH ?? '';
  const exe = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const dir of pathValue.split(process.platform === 'win32' ? ';' : ':')) {
    if (dir.trim() === '') continue;
    const candidate = join(dir, exe);
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

export function resolveNodeExecutable(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  for (const candidate of [env['OPEN_SCOUT_NODE'], env['npm_node_execpath'], env['NODE']]) {
    if (typeof candidate === 'string' && candidate.length > 0 && isExecutableFile(candidate)) {
      return candidate;
    }
  }
  const fromPath = findNodeInPath(env);
  if (fromPath !== undefined) return fromPath;
  const common =
    platform === 'win32'
      ? ['C:\\Program Files\\nodejs\\node.exe']
      : platform === 'darwin'
        ? ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']
        : ['/usr/local/bin/node', '/usr/bin/node'];
  for (const candidate of common) {
    if (isExecutableFile(candidate)) return candidate;
  }
  const nvmRoot = join(home, '.nvm', 'versions', 'node');
  try {
    const versions = readdirSync(nvmRoot).sort().reverse();
    for (const version of versions) {
      const candidate = join(nvmRoot, version, 'bin', 'node');
      if (isExecutableFile(candidate)) return candidate;
    }
  } catch {
    // nvm absent
  }
  const vitePlusRoot = join(home, '.vite-plus', 'js_runtime', 'node');
  try {
    const versions = readdirSync(vitePlusRoot).sort().reverse();
    for (const version of versions) {
      const candidate = join(vitePlusRoot, version, 'bin', 'node');
      if (isExecutableFile(candidate)) return candidate;
    }
  } catch {
    // vite-plus runtime absent
  }
  return platform === 'win32' ? 'node.exe' : 'node';
}

export async function callDaemon<T = unknown>(
  state: Pick<DaemonState, 'url' | 'authUrl'>,
  channel: 'autostart.get' | 'autostart.set',
  input?: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<T> {
  const token = new URL(state.authUrl).searchParams.get('token');
  if (token === null) throw new Error('Daemon auth URL has no token');
  const authResponse = await fetchImpl(`${state.url}/auth?token=${encodeURIComponent(token)}`, {
    redirect: 'manual',
  });
  const setCookie = authResponse.headers.get('set-cookie');
  if (setCookie === null) throw new Error('Daemon authentication failed');
  const cookie = setCookie.split(';')[0] ?? '';
  const method = channel === 'autostart.get' ? 'GET' : 'PUT';
  const headers: Record<string, string> = {
    cookie,
    origin: state.url,
    'x-openscout-client': 'web',
  };
  const init: RequestInit = { method, headers };
  if (input !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(input);
  }
  const response = await fetchImpl(`${state.url}/api/autostart`, init);
  const body = (await response.json()) as T | { error?: { message?: string } };
  if (!response.ok) {
    const message = (body as { error?: { message?: string } }).error?.message;
    throw new Error(message ?? `Daemon request failed (${response.status})`);
  }
  return body as T;
}
