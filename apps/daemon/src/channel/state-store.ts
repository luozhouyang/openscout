import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { AppError } from '@openscout/shared';

export interface ChannelState {
  version: 1;
  legacyCleanupVersion: number;
  extensionId?: string;
  extensionVersion?: string;
  token?: string;
  pairedAt?: string;
  lastSeenAt?: string;
}

export const DEFAULT_CHANNEL_STATE: ChannelState = {
  version: 1,
  legacyCleanupVersion: 0,
};

function isChannelState(value: unknown): value is ChannelState {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record['version'] === 1 &&
    typeof record['legacyCleanupVersion'] === 'number' &&
    (record['extensionId'] === undefined || typeof record['extensionId'] === 'string') &&
    (record['extensionVersion'] === undefined || typeof record['extensionVersion'] === 'string') &&
    (record['token'] === undefined || typeof record['token'] === 'string')
  );
}

/** Persists local channel pairing state as a 0600 JSON file in a 0700 directory. */
export class ChannelStateStore {
  constructor(private readonly filePath: string) {}

  async read(): Promise<ChannelState> {
    let raw: string;
    try {
      raw = await readFile(this.filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return { ...DEFAULT_CHANNEL_STATE };
      }
      // Permission and other I/O errors are real failures: do not silently
      // discard a state file we cannot read.
      throw new AppError('INVALID_DATA', `Unable to read channel state at ${this.filePath}`, {
        cause: error,
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      await this.quarantineCorruptFile();
      return { ...DEFAULT_CHANNEL_STATE };
    }
    if (!isChannelState(parsed)) {
      await this.quarantineCorruptFile();
      return { ...DEFAULT_CHANNEL_STATE };
    }
    return parsed;
  }

  async write(state: ChannelState): Promise<void> {
    const directory = path.dirname(this.filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700);

    // Write beside the target, tighten permissions, then rename over it so a
    // crash mid-write cannot leave a truncated or world-readable state file.
    const temporaryPath = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      await writeFile(temporaryPath, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
      await chmod(temporaryPath, 0o600);
      await rename(temporaryPath, this.filePath);
    } catch (error) {
      await rm(temporaryPath, { force: true }).catch(() => undefined);
      throw error;
    }
  }

  async update(patch: Partial<ChannelState>): Promise<ChannelState> {
    const next = { ...(await this.read()), ...patch, version: 1 as const };
    await this.write(next);
    return next;
  }

  /**
   * Moves an unparseable/invalid state file aside so the next launch starts
   * clean instead of failing forever on the same bytes.
   */
  private async quarantineCorruptFile(): Promise<void> {
    const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
    try {
      await rename(this.filePath, backupPath);
    } catch (error) {
      // If the file vanished between read and rename there is nothing to move.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw new AppError(
          'INVALID_DATA',
          `Unable to quarantine corrupt channel state at ${this.filePath}`,
          { cause: error },
        );
      }
    }
  }
}
