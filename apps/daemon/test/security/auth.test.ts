import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  AccessControl,
  accessFilePath,
  readCookie,
  SESSION_COOKIE,
} from '../../src/security/auth.ts';

describe('AccessControl', () => {
  let dataDir: string | undefined;

  afterEach(async () => {
    if (dataDir !== undefined) {
      await rm(dataDir, { recursive: true, force: true });
      dataDir = undefined;
    }
  });

  it('persists a new token in a 0600 file and reuses it', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-auth-'));
    const first = await AccessControl.loadOrCreate(dataDir);
    const mode = (await stat(accessFilePath(dataDir))).mode & 0o777;
    expect(mode).toBe(0o600);
    expect(first.token).toMatch(/^[0-9a-f]{64}$/u);
    const second = await AccessControl.loadOrCreate(dataDir);
    expect(second.token).toBe(first.token);
  });

  it('verifies access tokens without accepting wrong values', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-auth-'));
    const access = await AccessControl.loadOrCreate(dataDir);
    expect(access.verifyAccessToken(access.token)).toBe(true);
    expect(access.verifyAccessToken(undefined)).toBe(false);
    expect(access.verifyAccessToken('0'.repeat(64))).toBe(false);
    expect(access.verifyAccessToken(access.token.slice(1))).toBe(false);
  });

  it('signs session cookies and rejects tampered or expired values', async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'openscout-auth-'));
    let now = 1_000_000;
    const access = await AccessControl.loadOrCreate(dataDir, () => now);
    const cookie = access.createSessionCookie(10_000);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Max-Age=10');
    const header = cookie.split(';')[0] ?? '';
    const value = readCookie(header, SESSION_COOKIE);
    expect(value).toBeDefined();
    expect(access.verifySessionCookie(header)).toBe(true);
    expect(access.verifySessionCookie(`${header}x`)).toBe(false);
    expect(access.verifySessionCookie('other=1')).toBe(false);
    now += 20_000;
    expect(access.verifySessionCookie(header)).toBe(false);
  });
});
