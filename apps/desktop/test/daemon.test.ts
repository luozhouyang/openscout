import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  callDaemon,
  defaultUserDataDir,
  isProcessAlive,
  readDaemonState,
  resolveDaemonBinPath,
} from '../src/daemon.ts';

describe('desktop daemon helpers', () => {
  let dir: string | undefined;

  afterEach(async () => {
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  it('resolves platform data directories', () => {
    expect(defaultUserDataDir('darwin', {}, '/Users/a')).toBe(
      '/Users/a/Library/Application Support/OpenScout',
    );
    expect(defaultUserDataDir('linux', { XDG_DATA_HOME: '/xdg' }, '/home/a')).toBe(
      '/xdg/openscout',
    );
    expect(defaultUserDataDir('win32', { APPDATA: 'C:\\AppData' }, 'C:\\Users\\a')).toContain(
      'OpenScout',
    );
  });

  it('reads daemon state and checks liveness', async () => {
    dir = await mkdtemp(join(tmpdir(), 'openscout-desktop-'));
    await mkdir(join(dir, 'daemon'), { recursive: true });
    const state = {
      version: 1,
      pid: process.pid,
      host: '127.0.0.1',
      port: 47831,
      url: 'http://127.0.0.1:47831',
      authUrl: 'http://127.0.0.1:47831/auth?token=abc',
      dataDir: dir,
      startedAt: '2026-01-01T00:00:00.000Z',
    };
    await writeFile(join(dir, 'daemon', 'state.json'), JSON.stringify(state));
    expect(readDaemonState(dir)).toMatchObject({ pid: process.pid, port: 47831 });
    expect(isProcessAlive(process.pid)).toBe(true);
    expect(isProcessAlive(0)).toBe(false);
    await writeFile(join(dir, 'daemon', 'state.json'), '{bad');
    expect(readDaemonState(dir)).toBeUndefined();
  });

  it('calls the daemon REST API with the auth cookie', async () => {
    const cookieName = 'openscout_session';
    const cookieValue = ['session', 'value'].join('-');
    const cookie = `${cookieName}=${cookieValue}`;
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          headers: { 'set-cookie': `${cookie}; Path=/` },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ enabled: true, supported: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ) as unknown as typeof fetch;
    await expect(
      callDaemon(
        { url: 'http://127.0.0.1:47831', authUrl: 'http://127.0.0.1:47831/auth?token=t' },
        'autostart.get',
        undefined,
        fetchImpl,
      ),
    ).resolves.toEqual({ enabled: true, supported: true });
    const secondCall = (fetchImpl as unknown as { mock: { calls: unknown[][] } }).mock.calls[1];
    expect(secondCall?.[0]).toBe('http://127.0.0.1:47831/api/autostart');
    expect(secondCall?.[1]).toMatchObject({
      method: 'GET',
      headers: expect.objectContaining({
        cookie,
        origin: 'http://127.0.0.1:47831',
        'x-openscout-client': 'web',
      }),
    });
  });

  it('resolves the repo bin wrapper', () => {
    expect(resolveDaemonBinPath()).toContain('apps/daemon/bin/openscout.mjs');
  });
});
