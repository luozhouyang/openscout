import { browser } from 'wxt/browser';

/** True when Chrome reports that this content-script context was invalidated. */
export function isExtensionContextInvalidated(error: unknown): boolean {
  return error instanceof Error && /extension context invalidated/i.test(error.message);
}

/**
 * Sends a fire-and-forget runtime message.
 *
 * After an extension reload/update, Chrome throws synchronously when a content
 * script calls an extension API. The returned promise never exists in that
 * case, so `.catch()` alone cannot handle it. A page that stays open must keep
 * working; a missed status report is harmless.
 */
export function sendRuntimeMessageQuietly(message: unknown): void {
  try {
    void Promise.resolve(browser.runtime.sendMessage(message)).catch(() => undefined);
  } catch (error) {
    if (!isExtensionContextInvalidated(error)) {
      console.warn('[product-scout] runtime message failed', error);
    }
  }
}
