import { AppError } from '@product-scout/shared';
import { browser } from 'wxt/browser';

/** Ping sent to the content script to learn whether a page is ready. */
export const CONTENT_PING_MESSAGE = 'pi.content.ping';
/** Reply shape produced by the content script. */
export interface ContentPingResponse {
  ready: boolean;
  url: string;
}

export interface TabManagerOptions {
  readyTimeoutMs?: number;
  pollIntervalMs?: number;
  createTab?: (url: string, active: boolean) => Promise<number | undefined>;
  focusTab?: (tabId: number) => Promise<void>;
  closeTab?: (tabId: number) => Promise<void>;
  sendMessage?: (tabId: number, message: unknown) => Promise<unknown>;
  getTab?: (tabId: number) => Promise<unknown>;
  sleep?: (milliseconds: number) => Promise<void>;
  ownership?: TabOwnershipStore;
}

/** Persists owned tab ids across MV3 worker suspensions. */
export interface TabOwnershipStore {
  load(): Promise<number[]>;
  save(tabIds: number[]): Promise<void>;
}

export const OWNED_TABS_STORAGE_KEY = 'pi.ownedTaskTabIds';

const DEFAULT_READY_TIMEOUT_MS = 10_000;
const DEFAULT_POLL_INTERVAL_MS = 250;

function defaultOwnershipStore(): TabOwnershipStore {
  return {
    async load(): Promise<number[]> {
      const stored = await browser.storage.local.get(OWNED_TABS_STORAGE_KEY);
      const value = stored[OWNED_TABS_STORAGE_KEY];
      return Array.isArray(value)
        ? value.filter((entry): entry is number => typeof entry === 'number')
        : [];
    },
    async save(tabIds: number[]): Promise<void> {
      await browser.storage.local.set({ [OWNED_TABS_STORAGE_KEY]: tabIds });
    },
  };
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

/**
 * Owns the tabs created for collection tasks.
 *
 * The manager never inspects or manipulates tabs it did not create; existing
 * user tabs are only read through the extension's own messages.
 */
export class TabManager {
  private readonly ownedTabs = new Set<number>();
  private readonly readyTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly createTab: (url: string, active: boolean) => Promise<number | undefined>;
  private readonly focusTab: (tabId: number) => Promise<void>;
  private readonly closeTab: (tabId: number) => Promise<void>;
  private readonly sendMessage: (tabId: number, message: unknown) => Promise<unknown>;
  private readonly getTab: (tabId: number) => Promise<unknown>;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly ownership: TabOwnershipStore;

  constructor(options: TabManagerOptions = {}) {
    this.readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.createTab =
      options.createTab ??
      (async (url, active) => {
        const tab = await browser.tabs.create({ url, active });
        return tab.id;
      });
    this.focusTab =
      options.focusTab ??
      (async (tabId) => {
        await browser.tabs.update(tabId, { active: true });
      });
    this.closeTab =
      options.closeTab ??
      (async (tabId) => {
        await browser.tabs.remove(tabId);
      });
    this.sendMessage =
      options.sendMessage ??
      ((tabId, message) => browser.tabs.sendMessage(tabId, message) as Promise<unknown>);
    this.getTab =
      options.getTab ?? ((tabId) => browser.tabs.get(tabId) as unknown as Promise<unknown>);
    this.sleep = options.sleep ?? defaultSleep;
    this.ownership = options.ownership ?? defaultOwnershipStore();
  }

  /** Reloads persisted tab ownership and prunes tabs that no longer exist. */
  async restore(): Promise<number[]> {
    const stored = await this.ownership.load().catch(() => []);
    const alive: number[] = [];
    for (const tabId of stored) {
      try {
        await this.getTab(tabId);
        alive.push(tabId);
      } catch {
        // The user closed the tab while the worker was suspended.
      }
    }

    this.ownedTabs.clear();
    for (const tabId of alive) {
      this.ownedTabs.add(tabId);
    }
    await this.persist();
    return alive;
  }

  private async persist(): Promise<void> {
    try {
      await this.ownership.save(this.ownedTabIds());
    } catch {
      // Storage can fail during shutdown; ownership is still in memory.
    }
  }

  ownsTab(tabId: number): boolean {
    return this.ownedTabs.has(tabId);
  }

  ownedTabIds(): number[] {
    return [...this.ownedTabs];
  }

  /**
   * Opens a task tab and records ownership.
   *
   * Scheduled runs pass `{ active: false }` so they never steal the user's
   * focus; manual tasks keep the historical foreground behavior.
   */
  /** Sends one runtime message into a tab; the public transport for task runners. */
  sendToTab(tabId: number, message: unknown): Promise<unknown> {
    return this.sendMessage(tabId, message);
  }

  async openTaskTab(url: string, options: { active?: boolean } = {}): Promise<number> {
    const tabId = await this.createTab(url, options.active ?? true);
    if (tabId === undefined) {
      throw new AppError('INTERNAL_ERROR', 'The browser did not return a tab id');
    }
    this.ownedTabs.add(tabId);
    await this.persist();
    return tabId;
  }

  async focusTaskTab(tabId: number): Promise<void> {
    if (!this.ownsTab(tabId)) {
      throw new AppError('INVALID_INPUT', `Tab ${tabId} was not created by a collection task`);
    }
    await this.focusTab(tabId);
  }

  /**
   * Polls the content script until it answers the ping.
   *
   * A tab that has not finished loading rejects its messages, so failures are
   * retried until `readyTimeoutMs` elapses.
   */
  async waitForContentReady(tabId: number): Promise<ContentPingResponse> {
    if (!this.ownsTab(tabId)) {
      throw new AppError('INVALID_INPUT', `Tab ${tabId} was not created by a collection task`);
    }

    const deadline = Date.now() + this.readyTimeoutMs;
    let lastError: unknown;
    while (Date.now() < deadline) {
      try {
        const response = await this.sendMessage(tabId, { type: CONTENT_PING_MESSAGE });
        if (isContentPingResponse(response) && response.ready) {
          return response;
        }
      } catch (error) {
        lastError = error;
      }
      await this.sleep(this.pollIntervalMs);
    }

    throw new AppError(
      'BROWSER_DISCONNECTED',
      `Content script in tab ${tabId} did not become ready`,
      {
        cause: lastError,
        retryable: true,
      },
    );
  }

  /** Closes one owned tab; unknown tabs are ignored. */
  async closeTaskTab(tabId: number): Promise<void> {
    if (!this.ownedTabs.delete(tabId)) {
      return;
    }
    await this.persist();
    try {
      await this.closeTab(tabId);
    } catch {
      // The user may have closed the tab already.
    }
  }

  /** Closes every task tab. Used on cancel and worker shutdown. */
  async closeAllTaskTabs(): Promise<void> {
    await Promise.all([...this.ownedTabs].map((tabId) => this.closeTaskTab(tabId)));
  }
}

function isContentPingResponse(value: unknown): value is ContentPingResponse {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)['ready'] === true
  );
}
