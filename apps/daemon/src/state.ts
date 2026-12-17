import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export interface DaemonState {
  version: 1;
  pid: number;
  host: string;
  port: number;
  url: string;
  authUrl: string;
  dataDir: string;
  startedAt: string;
}

export function stateFilePath(dataDir: string): string {
  return join(dataDir, 'daemon', 'state.json');
}

function isState(value: unknown): value is DaemonState {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['version'] === 1 &&
    typeof record['pid'] === 'number' &&
    typeof record['port'] === 'number' &&
    typeof record['host'] === 'string' &&
    typeof record['url'] === 'string' &&
    typeof record['authUrl'] === 'string' &&
    typeof record['dataDir'] === 'string' &&
    typeof record['startedAt'] === 'string'
  );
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

export async function readState(dataDir: string): Promise<DaemonState | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(stateFilePath(dataDir), 'utf8'));
    return isState(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export async function writeState(dataDir: string, state: DaemonState): Promise<void> {
  const filePath = stateFilePath(dataDir);
  await mkdir(dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
  await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, filePath);
  await chmod(filePath, 0o600);
}

export async function clearState(dataDir: string, onlyPid?: number): Promise<void> {
  if (onlyPid !== undefined) {
    const current = await readState(dataDir);
    if (current !== undefined && current.pid !== onlyPid) {
      return;
    }
  }
  await unlink(stateFilePath(dataDir)).catch(() => undefined);
}
