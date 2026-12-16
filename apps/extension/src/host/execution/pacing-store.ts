import { browser } from 'wxt/browser';

import type { PacingState, PacingStorage } from '../../runtime/task/pacing.ts';

const KEY = 'pacing';

function isFiniteCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isOptionalTimestamp(value: unknown): boolean {
  // An unparseable timestamp would turn `Date.parse` into NaN and silently
  // bypass the minimum interval / cooldown, so reject it at the storage edge.
  return value === undefined || (typeof value === 'string' && Number.isFinite(Date.parse(value)));
}

function isPacingState(value: unknown, platform: string): value is PacingState {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    record['platform'] === platform &&
    typeof record['dayKey'] === 'string' &&
    typeof record['hourKey'] === 'string' &&
    isFiniteCount(record['hourlyUsed']) &&
    isFiniteCount(record['dailyUsed']) &&
    isOptionalTimestamp(record['lastRequestAt']) &&
    isOptionalTimestamp(record['cooldownUntil']) &&
    (record['requiresUser'] === undefined || typeof record['requiresUser'] === 'boolean')
  );
}

/**
 * Persists pacing state in `chrome.storage.local`.
 *
 * Storage is an optimization, not a source of truth: corrupt, partial or
 * unreadable data falls back to an empty table instead of blocking collection.
 */
export class PacingStore implements PacingStorage {
  async load(): Promise<Record<string, PacingState>> {
    try {
      const stored = (await browser.storage.local.get(KEY))[KEY];
      if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) {
        return {};
      }

      const states: Record<string, PacingState> = {};
      for (const [platform, entry] of Object.entries(stored)) {
        if (isPacingState(entry, platform)) {
          states[platform] = entry;
        }
      }
      return states;
    } catch (error) {
      console.warn('[pacing] failed to load state; starting from empty', error);
      return {};
    }
  }

  async save(state: Record<string, PacingState>): Promise<void> {
    try {
      await browser.storage.local.set({ [KEY]: state });
    } catch (error) {
      // Losing a write only weakens throttling until the next save; it must
      // not abort an otherwise valid collection.
      console.warn('[pacing] failed to persist state', error);
    }
  }
}
