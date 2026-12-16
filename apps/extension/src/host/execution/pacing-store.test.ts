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

import { PacingStore } from './pacing-store.ts';

const VALID = {
  platform: 'etsy',
  dayKey: '2026-12-11',
  hourKey: '2026-12-11T00',
  hourlyUsed: 3,
  dailyUsed: 9,
  lastRequestAt: '2026-12-11T00:00:01.000Z',
  cooldownUntil: '2026-12-11T00:01:00.000Z',
};

beforeEach(() => {
  storage.data = {};
});

describe('PacingStore', () => {
  it('loads valid state per platform', async () => {
    storage.data['pacing'] = { etsy: VALID };

    await expect(new PacingStore().load()).resolves.toEqual({ etsy: VALID });
  });

  it('drops entries with unparseable dates instead of bypassing pacing', async () => {
    storage.data['pacing'] = {
      etsy: { ...VALID, lastRequestAt: 'not-a-date' },
      temu: { ...VALID, platform: 'temu', cooldownUntil: 'whenever' },
      ebay: { ...VALID, platform: 'ebay' },
    };

    await expect(new PacingStore().load()).resolves.toEqual({
      ebay: { ...VALID, platform: 'ebay' },
    });
  });

  it('falls back to an empty table for corrupt or partial storage', async () => {
    storage.data['pacing'] = 'broken';
    await expect(new PacingStore().load()).resolves.toEqual({});

    storage.data['pacing'] = { etsy: { platform: 'etsy', hourlyUsed: 'many' } };
    await expect(new PacingStore().load()).resolves.toEqual({});
  });

  it('saves the state table back to local storage', async () => {
    const state = {
      etsy: VALID,
      temu: { ...VALID, platform: 'temu' },
    };
    await new PacingStore().save(state);

    expect(storage.data['pacing']).toEqual(state);
  });
});
