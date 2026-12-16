/**
 * Page visibility helpers for user-assisted social capture.
 *
 * Capture must never scroll, click or expand comments while the tab is in the
 * background: hidden tabs are throttled and the user cannot see the result.
 * These helpers stay pure and injectable so the content script and tests share
 * the same behavior without reaching into a live DOM.
 */

/** The parts of `document` the visibility helpers need. */
export interface VisibilitySource {
  readonly visibilityState: DocumentVisibilityState;
  addEventListener(type: 'visibilitychange', listener: EventListener): void;
  removeEventListener(type: 'visibilitychange', listener: EventListener): void;
}

/**
 * Whether the page can run capture steps.
 *
 * True unless the document explicitly reports `hidden`. An unknown state is
 * treated as visible so a missing API never blocks a foreground capture.
 */
export function isPageVisible(source: Pick<Document, 'visibilityState'> = document): boolean {
  return source.visibilityState !== 'hidden';
}

/**
 * Resolves once the page is visible.
 *
 * Resolves immediately with true when the page is already visible. Otherwise it
 * listens for the next `visibilitychange` and resolves true when the page
 * becomes visible, or false when the caller's signal aborts. There is no timer
 * or polling: a hidden page can wait indefinitely, and every exit path removes
 * both listeners.
 */
export function waitForPageVisible(
  source: VisibilitySource = document,
  signal?: AbortSignal,
): Promise<boolean> {
  if (isPageVisible(source)) {
    return Promise.resolve(true);
  }
  if (signal?.aborted === true) {
    return Promise.resolve(false);
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;

    function settle(visible: boolean): void {
      if (settled) {
        return;
      }
      settled = true;
      source.removeEventListener('visibilitychange', onVisibilityChange);
      signal?.removeEventListener('abort', onAbort);
      resolve(visible);
    }

    function onVisibilityChange(): void {
      if (isPageVisible(source)) {
        settle(true);
      }
    }

    function onAbort(): void {
      settle(false);
    }

    source.addEventListener('visibilitychange', onVisibilityChange);
    signal?.addEventListener('abort', onAbort);

    // The page or the signal may have changed between the first read and the
    // listener registration; re-check both instead of hanging.
    if (isPageVisible(source)) {
      settle(true);
    } else if (signal?.aborted === true) {
      settle(false);
    }
  });
}
