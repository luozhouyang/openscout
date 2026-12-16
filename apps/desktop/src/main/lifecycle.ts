import { app } from 'electron';

interface LifecycleOptions {
  /**
   * Reveal the main window: create it when it was destroyed, restore it when
   * minimized, then show and focus it. The owner of that window owns the logic,
   * so this module never builds a second, divergent code path.
   */
  revealMainWindow: () => void;
}

export function registerLifecycle({ revealMainWindow }: LifecycleOptions): void {
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('activate', () => {
    revealMainWindow();
  });
}
