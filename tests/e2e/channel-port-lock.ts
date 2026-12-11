import { randomUUID } from 'node:crypto';
import { open, readFile, stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { CHANNEL_PORT } from '@product-scout/contracts';

/**
 * Cross-process lock for the fixed desktop channel port (47831).
 *
 * Playwright's `fullyParallel` default runs spec files in separate workers.
 * `channel-connection.spec.ts` and the marketplace chain both need the same
 * port, and without a shared lock both can observe a free port, race to bind,
 * and silently skip. This file is acquired before either spec starts a channel
 * server and released in `afterAll`/the test `finally`.
 *
 * A lock left by a dead process (or a previous run in this same worker) is
 * removed automatically. A live holder is waited out for up to a minute so a
 * normal E2E handoff succeeds instead of skipping.
 */

const DEFAULT_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 200;
const STALE_AFTER_MS = 15 * 60_000;

interface ChannelPortLockRecord {
  pid: number;
  port: number;
  owner: string;
  token: string;
  acquiredAt: string;
}

export class ChannelPortLockError extends Error {
  constructor(
    readonly reason: string,
    readonly hint: string,
  ) {
    super(`${reason} ${hint}`);
    this.name = 'ChannelPortLockError';
  }
}

export interface ChannelPortLock {
  readonly path: string;
  /** Port the lock protects. */
  readonly port: number;
  release(): Promise<void>;
}

export interface ChannelPortLockOptions {
  port?: number;
  /** Human-readable owner used in timeout diagnostics. */
  owner?: string;
  timeoutMs?: number;
}

export function channelPortLockPath(port: number = CHANNEL_PORT): string {
  return join(tmpdir(), `product-intelligence-e2e-channel-${port}.lock`);
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, milliseconds);
  });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

async function readLock(path: string): Promise<ChannelPortLockRecord | undefined> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return undefined;
    }
    const record = parsed as Partial<ChannelPortLockRecord>;
    return typeof record.pid === 'number' &&
      typeof record.port === 'number' &&
      typeof record.owner === 'string' &&
      typeof record.token === 'string' &&
      typeof record.acquiredAt === 'string'
      ? (record as ChannelPortLockRecord)
      : undefined;
  } catch {
    return undefined;
  }
}

async function isStale(path: string): Promise<boolean> {
  const record = await readLock(path);
  if (record === undefined) {
    // A partially written lock is only removable once it has had time to
    // settle; otherwise a concurrent creator's exclusive open would be stolen.
    try {
      const info = await stat(path);
      return Date.now() - info.mtimeMs > STALE_AFTER_MS;
    } catch {
      return true;
    }
  }

  // Playwright reuses a worker process across test files. A lock owned by this
  // process but not released by a previous file is stale by definition here.
  if (record.pid === process.pid) {
    return true;
  }
  if (!isProcessAlive(record.pid)) {
    return true;
  }
  const acquiredAt = Date.parse(record.acquiredAt);
  return Number.isFinite(acquiredAt) && Date.now() - acquiredAt > STALE_AFTER_MS;
}

async function describeHolder(path: string): Promise<string> {
  const record = await readLock(path);
  return record === undefined
    ? 'unknown process'
    : `pid ${record.pid} (${record.owner}, since ${record.acquiredAt})`;
}

/**
 * Waits for an exclusive lock on the channel port, then returns a handle whose
 * `release()` removes it. Throws `ChannelPortLockError` after the timeout so
 * callers can skip with an actionable reason.
 */
export async function acquireChannelPortLock(
  options: ChannelPortLockOptions = {},
): Promise<ChannelPortLock> {
  const port = options.port ?? CHANNEL_PORT;
  const owner = options.owner ?? 'e2e';
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const path = channelPortLockPath(port);
  const token = randomUUID();
  const deadline = Date.now() + timeoutMs;

  for (;;) {
    try {
      const handle = await open(path, 'wx', 0o600);
      try {
        const record: ChannelPortLockRecord = {
          pid: process.pid,
          port,
          owner,
          token,
          acquiredAt: new Date().toISOString(),
        };
        await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8');
      } finally {
        await handle.close();
      }

      let released = false;
      return {
        path,
        port,
        async release() {
          if (released) {
            return;
          }
          released = true;
          const current = await readLock(path);
          if (current?.token === token) {
            await unlink(path).catch(() => undefined);
          }
        },
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw error;
      }
    }

    if (await isStale(path)) {
      await unlink(path).catch(() => undefined);
      continue;
    }

    if (Date.now() >= deadline) {
      throw new ChannelPortLockError(
        `Timed out after ${timeoutMs}ms waiting for the channel port ${port} lock (held by ${await describeHolder(path)}).`,
        'Another E2E worker or the desktop app is using the channel; run with PW_WORKERS=1 or quit the desktop app.',
      );
    }

    await sleep(POLL_INTERVAL_MS);
  }
}
