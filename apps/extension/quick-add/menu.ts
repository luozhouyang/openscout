import { QUICK_ADD_FEATURE } from '@product-scout/contracts';
import { browser } from 'wxt/browser';

import { menuStateFor, type Capability } from './menu-state.ts';

export const QUICK_ADD_MENU_ID = 'quick-add';
const DOCUMENT_URL_PATTERNS = [
  'https://www.etsy.com/*',
  'https://www.temu.com/*',
  'https://www.amazon.com/*',
];
const MENU_OPTIONS = {
  id: QUICK_ADD_MENU_ID,
  title: '添加到 ProductScout',
  contexts: ['link', 'image', 'page', 'selection'],
  documentUrlPatterns: DOCUMENT_URL_PATTERNS,
} as const;

function createMenuItem(): void {
  browser.contextMenus.create(
    {
      ...MENU_OPTIONS,
      contexts: [...MENU_OPTIONS.contexts],
      documentUrlPatterns: [...DOCUMENT_URL_PATTERNS],
    },
    () => {
      // Duplicate ids on a dev reload are expected; the existing item stands.
      if (browser.runtime.lastError) {
        return;
      }
    },
  );
}

/** Rebuilds the menu from scratch; used when the extension installs/updates. */
export function createQuickAddMenu(): void {
  browser.contextMenus.removeAll(createMenuItem);
}

/**
 * Creates the menu item when it is missing.
 *
 * Chrome clears an extension's context menus when it is reloaded, disabled or
 * re-enabled, and none of those transitions fire runtime.onInstalled or
 * runtime.onStartup. The background therefore calls this on every worker boot;
 * a duplicate id means the item is already there.
 */
export function ensureQuickAddMenu(): void {
  createMenuItem();
}

/** Applies the capability tri-state to the menu item. */
export function updateQuickAddMenu(capability: Capability): void {
  const state = menuStateFor(capability);
  browser.contextMenus.update(
    QUICK_ADD_MENU_ID,
    { enabled: state.enabled, title: state.title },
    () => {
      // The item may not exist before the menu is first created.
      if (browser.runtime.lastError) {
        return;
      }
    },
  );
}

export function hasQuickAddFeature(capability: Capability): boolean {
  return (
    capability.featuresSeen === true && capability.features?.includes(QUICK_ADD_FEATURE) === true
  );
}
