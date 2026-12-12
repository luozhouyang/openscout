import { beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({
  data: {} as Record<string, unknown>,
}));

vi.mock('wxt/browser', () => ({
  browser: {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: storage.data[key] }),
        set: async (value: Record<string, unknown>) => {
          Object.assign(storage.data, value);
        },
      },
    },
  },
}));

import {
  PLATFORM_STATUS_SCHEMA_VERSION,
  PLATFORM_STATUS_STORAGE_KEY,
  PlatformStatusStore,
  defaultPlatformStatusTable,
  isAwaitingLogin,
  isPlatformEnabled,
  sanitizePlatformStatusTable,
} from './status';

beforeEach(() => {
  storage.data = {};
});

describe('platform status defaults', () => {
  it('enables only the existing marketplaces', () => {
    const table = defaultPlatformStatusTable();
    expect(table.etsy.enabled).toBe(true);
    expect(table.temu.enabled).toBe(true);
    expect(table.tiktok.enabled).toBe(false);
    expect(table.amazon.enabled).toBe(false);
    expect(table.reddit).toEqual({ enabled: false, login: 'unknown' });
  });
});

describe('PlatformStatusStore', () => {
  it('loads defaults when nothing was stored', async () => {
    await expect(new PlatformStatusStore().load()).resolves.toEqual(defaultPlatformStatusTable());
  });

  it('persists a toggled platform under the versioned key', async () => {
    const store = new PlatformStatusStore();
    await store.setEnabled('reddit', true);

    expect(storage.data[PLATFORM_STATUS_STORAGE_KEY]).toEqual({
      version: PLATFORM_STATUS_SCHEMA_VERSION,
      platforms: expect.objectContaining({
        reddit: { enabled: true, login: 'unknown' },
        etsy: { enabled: true, login: 'unknown' },
      }),
    });
    await expect(store.isEnabled('reddit')).resolves.toBe(true);
  });

  it('records an Amazon login report without enabling collection', async () => {
    const store = new PlatformStatusStore();
    await store.recordReport('amazon', 'logged_in', '2026-12-12T10:00:00.000Z');

    const table = await store.load();
    expect(table.amazon).toEqual({
      enabled: false,
      login: 'logged_in',
      checkedAt: '2026-12-12T10:00:00.000Z',
    });
  });

  it('keeps the waiting window through unknown and logged_out reports', async () => {
    const store = new PlatformStatusStore();
    await store.markLoginOpened('reddit', '2026-12-12T10:00:00.000Z', 77);
    let table = await store.load();
    expect(isAwaitingLogin(table.reddit, Date.parse('2026-12-12T10:01:00.000Z'))).toBe(true);

    await store.recordReport('reddit', 'unknown', '2026-12-12T10:02:00.000Z');
    table = await store.load();
    expect(table.reddit).toEqual({
      enabled: false,
      login: 'unknown',
      checkedAt: '2026-12-12T10:02:00.000Z',
      openLoginAt: '2026-12-12T10:00:00.000Z',
      loginTabId: 77,
    });

    // A login page often still renders anonymous markers; that report must
    // not cancel the user's in-progress login.
    await store.recordReport('reddit', 'logged_out', '2026-12-12T10:03:00.000Z');
    table = await store.load();
    expect(table.reddit.login).toBe('logged_out');
    expect(table.reddit.openLoginAt).toBe('2026-12-12T10:00:00.000Z');
    expect(table.reddit.loginTabId).toBe(77);
    expect(isAwaitingLogin(table.reddit, Date.parse('2026-12-12T10:04:00.000Z'))).toBe(true);

    await store.recordReport('reddit', 'logged_in', '2026-12-12T10:05:00.000Z');
    table = await store.load();
    expect(table.reddit.login).toBe('logged_in');
    expect(table.reddit.checkedAt).toBe('2026-12-12T10:05:00.000Z');
    expect(table.reddit.openLoginAt).toBeUndefined();
    expect(table.reddit.loginTabId).toBeUndefined();
    expect(isAwaitingLogin(table.reddit)).toBe(false);
  });

  it('clears only the platform whose login tab was closed', async () => {
    const store = new PlatformStatusStore();
    await store.markLoginOpened('reddit', '2026-12-12T10:00:00.000Z', 71);
    await store.markLoginOpened('tiktok', '2026-12-12T10:00:00.000Z', 72);

    await expect(store.clearLoginTab(72)).resolves.toBe(true);
    let table = await store.load();
    expect(table.tiktok.openLoginAt).toBeUndefined();
    expect(table.tiktok.loginTabId).toBeUndefined();
    expect(table.reddit.openLoginAt).toBe('2026-12-12T10:00:00.000Z');
    expect(table.reddit.loginTabId).toBe(71);

    await expect(store.clearLoginTab(999)).resolves.toBe(false);
    table = await store.load();
    expect(table.reddit.openLoginAt).toBe('2026-12-12T10:00:00.000Z');
  });

  it('serializes concurrent updates instead of losing one', async () => {
    const store = new PlatformStatusStore();
    await Promise.all([
      store.setEnabled('reddit', true),
      store.recordReport('reddit', 'logged_out', '2026-12-12T11:00:00.000Z'),
      store.setEnabled('tiktok', true),
    ]);

    const table = await store.load();
    expect(table.reddit.enabled).toBe(true);
    expect(table.reddit.login).toBe('logged_out');
    expect(table.reddit.checkedAt).toBe('2026-12-12T11:00:00.000Z');
    expect(table.tiktok.enabled).toBe(true);
  });
});

describe('sanitizePlatformStatusTable', () => {
  it('drops unknown platforms and normalizes malformed values', () => {
    const table = sanitizePlatformStatusTable({
      version: 1,
      platforms: {
        reddit: {
          enabled: 'yes',
          login: 'signed-in',
          checkedAt: 'soon',
          openLoginAt: 42,
          loginTabId: 0,
          errorCode: 'legacy-error-code',
        },
        etsy: { enabled: false, login: 'anonymous' },
        ghost: { enabled: true, login: 'logged_in' },
      },
    });

    expect(table.reddit.enabled).toBe(false);
    expect(table.reddit.login).toBe('unknown');
    expect(table.reddit.checkedAt).toBeUndefined();
    expect(table.reddit.openLoginAt).toBeUndefined();
    expect(table.reddit.loginTabId).toBeUndefined();
    expect(table.reddit).not.toHaveProperty('errorCode');
    expect(table.etsy.enabled).toBe(false);
    expect(table.etsy.login).toBe('unknown');
    expect(table).not.toHaveProperty('ghost');
  });

  it('normalizes valid dates to ISO and ignores non-object tables', () => {
    const table = sanitizePlatformStatusTable({
      temu: {
        checkedAt: '2026-12-12T10:00:00+08:00',
        openLoginAt: '2026-12-12T10:00:00+08:00',
        login: 'logged_in',
        enabled: true,
        loginTabId: 5,
      },
    });
    expect(table.temu.checkedAt).toBe('2026-12-12T02:00:00.000Z');
    expect(table.temu.openLoginAt).toBe('2026-12-12T02:00:00.000Z');
    expect(table.temu.loginTabId).toBe(5);
    expect(sanitizePlatformStatusTable('broken')).toEqual(defaultPlatformStatusTable());
  });

  it('rejects unknown entries instead of reporting them as enabled', () => {
    const table = defaultPlatformStatusTable();
    expect(isPlatformEnabled(table, 'etsy')).toBe(true);
    expect(isPlatformEnabled(table, 'amazon')).toBe(false);
  });
});

describe('isAwaitingLogin', () => {
  const base = { enabled: true, login: 'logged_out' as const };

  it('expires after the bounded window and never waits for a signed-in page', () => {
    const startedAt = '2026-12-12T10:00:00.000Z';
    expect(
      isAwaitingLogin({ ...base, openLoginAt: startedAt }, Date.parse('2026-12-12T10:05:00.000Z')),
    ).toBe(true);
    expect(
      isAwaitingLogin({ ...base, openLoginAt: startedAt }, Date.parse('2026-12-12T10:11:00.000Z')),
    ).toBe(false);
    expect(
      isAwaitingLogin(
        { ...base, login: 'logged_in', openLoginAt: startedAt },
        Date.parse('2026-12-12T10:01:00.000Z'),
      ),
    ).toBe(false);
  });
});
