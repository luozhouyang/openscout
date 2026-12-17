import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { clearState, isProcessAlive, readState, stateFilePath, writeState } from '../src/state.ts';

describe('daemon state file', () => {
  let dataDir: string | undefined;

  afterEach(async () => {
    if (dataDir !== undefined) {
      await rm(dataDir, { recursive: true, force: true });
      dataDir = undefined;
    }
  });

  it('writes and reads state atomically with 0600 permissions', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-state-'));
    const state = {
      version: 1 as const,
      pid: process.pid,
      host: '127.0.0.1',
      port: 47831,
      url: 'http://127.0.0.1:47831',
      authUrl: 'http://127.0.0.1:47831/auth?token=abc',
      dataDir,
      startedAt: '2026-01-01T00:00:00.000Z',
    };
    await writeState(dataDir, state);
    expect(await readState(dataDir)).toEqual(state);
    expect((await stat(stateFilePath(dataDir))).mode & 0o777).toBe(0o600);
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    await clearState(dataDir, state.pid + 1);
    expect(await readState(dataDir)).toEqual(state);
    await clearState(dataDir, state.pid);
    expect(await readState(dataDir)).toBeUndefined();
  });
});
