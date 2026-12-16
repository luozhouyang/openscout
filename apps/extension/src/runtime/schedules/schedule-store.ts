import { browser } from 'wxt/browser';

import { CollectionScheduleSchema, type CollectionSchedule } from './schedule.ts';

const STORAGE_KEY = 'collectionSchedules';

/**
 * Persists collection schedules in `chrome.storage.local`.
 *
 * Schedules are extension-local data; the desktop never needs to know about
 * them. Rows that no longer match the schema are dropped instead of breaking
 * the whole list (for example after a downgrade).
 */
export class ScheduleStore {
  async load(): Promise<CollectionSchedule[]> {
    const stored = (await browser.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
    if (!Array.isArray(stored)) {
      return [];
    }
    return stored.flatMap((value) => {
      const parsed = CollectionScheduleSchema.safeParse(value);
      return parsed.success ? [parsed.data] : [];
    });
  }

  async save(schedules: CollectionSchedule[]): Promise<void> {
    await browser.storage.local.set({ [STORAGE_KEY]: schedules });
  }
}
