import { browser } from 'wxt/browser';

import {
  PLATFORM_CATALOG,
  getPlatformEntry,
  type PlatformCatalogEntry,
  type PlatformId,
} from './catalog';

/** Versioned extension-local key; a schema change moves to `.v2`. */
export const PLATFORM_STATUS_STORAGE_KEY = 'platform-status.v1';
export const PLATFORM_STATUS_SCHEMA_VERSION = 1;

/** Stable code the popup and desktop can localize without parsing copy. */
export const PLATFORM_DISABLED_ERROR_CODE = 'PLATFORM_DISABLED';

/** How long an opened login tab keeps the row in "waiting for login". */
export const PLATFORM_LOGIN_WAIT_MS = 10 * 60 * 1_000;

const MAX_DATE_LENGTH = 40;

export type PlatformLoginState = 'logged_in' | 'logged_out' | 'unknown';

export interface PlatformStatus {
  enabled: boolean;
  login: PlatformLoginState;
  /** Last page report, in ISO form. */
  checkedAt?: string;
  /** Set when the popup opened the platform's login page. */
  openLoginAt?: string;
  /** Tab opened for that login page; cleared when the tab closes. */
  loginTabId?: number;
}

export type PlatformStatusTable = Record<PlatformId, PlatformStatus>;

interface PersistedPlatformStatus {
  version: typeof PLATFORM_STATUS_SCHEMA_VERSION;
  platforms: Record<string, unknown>;
}

export interface PlatformStatusStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(value: Record<string, unknown>): Promise<void>;
}

function defaultStorage(): PlatformStatusStorage {
  return {
    get: (key) => browser.storage.local.get(key) as Promise<Record<string, unknown>>,
    set: (value) => browser.storage.local.set(value),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function defaultStatus(entry: PlatformCatalogEntry): PlatformStatus {
  return { enabled: entry.enabledByDefault, login: 'unknown' };
}

/** One fresh table; every catalog row is present with its default. */
export function defaultPlatformStatusTable(): PlatformStatusTable {
  const table = {} as PlatformStatusTable;
  for (const entry of PLATFORM_CATALOG) {
    table[entry.id] = defaultStatus(entry);
  }
  return table;
}

function sanitizeLogin(value: unknown): PlatformLoginState {
  return value === 'logged_in' || value === 'logged_out' || value === 'unknown' ? value : 'unknown';
}

/** Normalizes to ISO or drops unparseable/oversized values. */
function sanitizeDate(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DATE_LENGTH) {
    return undefined;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

function sanitizeStatus(entry: PlatformCatalogEntry, raw: unknown): PlatformStatus {
  const fallback = defaultStatus(entry);
  if (!isRecord(raw)) {
    return fallback;
  }

  const status: PlatformStatus = {
    enabled: typeof raw['enabled'] === 'boolean' ? raw['enabled'] : fallback.enabled,
    login: sanitizeLogin(raw['login']),
  };
  const checkedAt = sanitizeDate(raw['checkedAt']);
  if (checkedAt !== undefined) {
    status.checkedAt = checkedAt;
  }
  const openLoginAt = sanitizeDate(raw['openLoginAt']);
  if (openLoginAt !== undefined) {
    status.openLoginAt = openLoginAt;
    // A tab id without a live waiting window is stale and would otherwise be
    // matched against a reused tab id after a browser restart.
    const loginTabId = raw['loginTabId'];
    if (typeof loginTabId === 'number' && Number.isSafeInteger(loginTabId) && loginTabId > 0) {
      status.loginTabId = loginTabId;
    }
  }
  return status;
}

/**
 * Builds a complete table from persisted data.
 *
 * Missing rows fall back to their catalog default instead of becoming
 * disabled, so an extension upgrade cannot silently stop Etsy/Temu. Unknown
 * platform keys and malformed values are ignored.
 */
export function sanitizePlatformStatusTable(value: unknown): PlatformStatusTable {
  const table = defaultPlatformStatusTable();
  if (!isRecord(value)) {
    return table;
  }
  const source = isRecord(value['platforms']) ? value['platforms'] : value;
  for (const entry of PLATFORM_CATALOG) {
    table[entry.id] = sanitizeStatus(entry, source[entry.id]);
  }
  return table;
}

/** Whether capture may start for this platform. */
export function isPlatformEnabled(table: PlatformStatusTable, platform: PlatformId): boolean {
  return table[platform]?.enabled === true;
}

/**
 * True while the user is expected to finish a login in the tab the popup
 * opened. A concrete authenticated report clears it; unknown reports do not.
 */
export function isAwaitingLogin(
  status: PlatformStatus,
  now = Date.now(),
  windowMs = PLATFORM_LOGIN_WAIT_MS,
): boolean {
  if (status.openLoginAt === undefined || status.login === 'logged_in') {
    return false;
  }
  const startedAt = Date.parse(status.openLoginAt);
  if (Number.isNaN(startedAt)) {
    return false;
  }
  return now >= startedAt && now - startedAt < windowMs;
}

/**
 * Reads and writes `platform-status.v1` in local storage.
 *
 * Writes are serialized per store instance so a popup toggle and a content
 * report cannot interleave a load/save pair and lose one update.
 */
export class PlatformStatusStore {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly storage: PlatformStatusStorage;

  constructor(storage?: PlatformStatusStorage) {
    this.storage = storage ?? defaultStorage();
  }

  async load(): Promise<PlatformStatusTable> {
    try {
      const stored = await this.storage.get(PLATFORM_STATUS_STORAGE_KEY);
      return sanitizePlatformStatusTable(stored[PLATFORM_STATUS_STORAGE_KEY]);
    } catch {
      return defaultPlatformStatusTable();
    }
  }

  async save(table: PlatformStatusTable): Promise<void> {
    const sanitized = sanitizePlatformStatusTable(table);
    const persisted: PersistedPlatformStatus = {
      version: PLATFORM_STATUS_SCHEMA_VERSION,
      platforms: sanitized,
    };
    await this.storage.set({ [PLATFORM_STATUS_STORAGE_KEY]: persisted });
  }

  async setEnabled(platform: PlatformId, enabled: boolean): Promise<PlatformStatusTable> {
    return this.update(platform, (current) => ({ ...current, enabled }));
  }

  /**
   * Records one page report.
   *
   * Only a positive authenticated observation closes the waiting window. A
   * login page usually still contains anonymous markers, so a logged_out
   * report must not cancel the user's in-progress login.
   */
  async recordReport(
    platform: PlatformId,
    login: PlatformLoginState,
    checkedAt: string,
  ): Promise<PlatformStatusTable> {
    return this.update(platform, (current) => {
      const next: PlatformStatus = { ...current, login, checkedAt };
      if (login === 'logged_in') {
        delete next.openLoginAt;
        delete next.loginTabId;
      }
      return next;
    });
  }

  async markLoginOpened(
    platform: PlatformId,
    at: string,
    tabId?: number,
  ): Promise<PlatformStatusTable> {
    return this.update(platform, (current) => ({
      ...current,
      openLoginAt: at,
      ...(tabId === undefined ? {} : { loginTabId: tabId }),
    }));
  }

  /**
   * Clears the waiting window when its login tab is closed.
   *
   * The tab id is stored with the bounded `openLoginAt` window so a worker
   * restart can still settle the row when the browser reports the removal.
   */
  async clearLoginTab(tabId: number): Promise<boolean> {
    if (!Number.isSafeInteger(tabId) || tabId <= 0) {
      return false;
    }
    const run = this.chain.then(async () => {
      const table = await this.load();
      let changed = false;
      for (const entry of PLATFORM_CATALOG) {
        const current = table[entry.id];
        if (current.loginTabId !== tabId) {
          continue;
        }
        const next: PlatformStatus = { ...current };
        delete next.openLoginAt;
        delete next.loginTabId;
        table[entry.id] = next;
        changed = true;
      }
      if (changed) {
        await this.save(table);
      }
      return changed;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  async isEnabled(platform: PlatformId): Promise<boolean> {
    return isPlatformEnabled(await this.load(), platform);
  }

  private async update(
    platform: PlatformId,
    mutate: (current: PlatformStatus) => PlatformStatus,
  ): Promise<PlatformStatusTable> {
    if (getPlatformEntry(platform) === undefined) {
      throw new Error(`unknown platform: ${String(platform)}`);
    }
    const run = this.chain.then(async () => {
      const current = await this.load();
      const next: PlatformStatusTable = {
        ...current,
        [platform]: mutate(current[platform]),
      };
      await this.save(next);
      return sanitizePlatformStatusTable(next);
    });
    this.chain = run.catch(() => undefined);
    return run;
  }
}
