import type { BrowserWindow } from 'electron';

export interface CloseDecisionInput {
  /** Whether the "close to tray" preference is on. */
  closeToTray: boolean;
  /** True once a real quit is under way (tray Quit, Cmd+Q, updater). */
  isQuitting: boolean;
}

export type CloseDecision = 'hide' | 'close';

/**
 * The whole close policy, kept pure so it is unit-tested without Electron.
 *
 * Only a user close with the preference on hides the window; every quit path
 * sets `isQuitting` first so the real shutdown is never intercepted.
 */
export function decideCloseAction({ closeToTray, isQuitting }: CloseDecisionInput): CloseDecision {
  return closeToTray && !isQuitting ? 'hide' : 'close';
}

export interface AttachCloseToTrayOptions {
  isCloseToTrayEnabled: () => boolean;
  isQuitting: () => boolean;
  /** Called after the window was hidden; used for the one-time hint. */
  onHidden?: (() => void) | undefined;
}

/**
 * Hides the window instead of destroying it while the preference is on.
 * Returns a detach function so the wiring can be removed in tests or teardown.
 */
export function attachCloseToTray(
  window: BrowserWindow,
  options: AttachCloseToTrayOptions,
): () => void {
  const onClose = (event: Electron.Event): void => {
    const action = decideCloseAction({
      closeToTray: options.isCloseToTrayEnabled(),
      isQuitting: options.isQuitting(),
    });
    if (action === 'close') {
      return;
    }
    event.preventDefault();
    window.hide();
    options.onHidden?.();
  };

  window.on('close', onClose);
  return () => {
    window.removeListener('close', onClose);
  };
}
