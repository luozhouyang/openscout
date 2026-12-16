import { join } from 'node:path';

import { Menu, Notification, Tray, nativeImage } from 'electron';

import { trayLabelsFor } from './tray-labels';

export interface CreateAppTrayOptions {
  /** Reveal and focus the main window. */
  reveal: () => void;
  /** Hide the main window. */
  hide: () => void;
  /** Quit for real; the caller sets its `isQuitting` flag first. */
  quit: () => void;
  /** Directory holding `trayTemplate.png` and `tray.png`. */
  iconDirectory: string;
  /** `app.getLocale()`, e.g. `zh-CN`. */
  locale: string;
  platform?: NodeJS.Platform | undefined;
}

/**
 * Tray glyph directory. In development the main bundle lives in `out/main`, so
 * `../../resources/tray` resolves to `apps/desktop/resources/tray`; packaged
 * builds get the copy that `electron-builder.yml` places under
 * `process.resourcesPath/tray`.
 */
export function resolveTrayIconDirectory(isPackaged: boolean): string {
  return isPackaged ? join(process.resourcesPath, 'tray') : join(__dirname, '../../resources/tray');
}

/**
 * Builds the tray icon and its menu. A `Tray` must be kept referenced by the
 * caller: a garbage-collected `Tray` silently disappears from the menu bar.
 *
 * On macOS a context menu is shown for any click, so the menu carries "show
 * window". On Windows and Linux a left click emits `click` and reveals.
 */
export function createAppTray(options: CreateAppTrayOptions): Tray {
  const platform = options.platform ?? process.platform;
  const labels = trayLabelsFor(options.locale);
  const iconName = platform === 'darwin' ? 'trayTemplate.png' : 'tray.png';
  const image = nativeImage.createFromPath(join(options.iconDirectory, iconName));
  if (platform === 'darwin') {
    image.setTemplateImage(true);
  }

  const tray = new Tray(image);
  tray.setToolTip(labels.tooltip);
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: labels.show, click: () => options.reveal() },
      { label: labels.hide, click: () => options.hide() },
      { type: 'separator' },
      { label: labels.quit, click: () => options.quit() },
    ]),
  );
  tray.on('click', () => options.reveal());
  return tray;
}

/**
 * One-time hint that closing did not quit the app. Platforms without
 * notification support simply skip it.
 */
export function showTrayHint(reveal: () => void, locale: string): void {
  if (!Notification.isSupported()) {
    return;
  }
  const labels = trayLabelsFor(locale);
  const notification = new Notification({ title: labels.tooltip, body: labels.hintBody });
  notification.on('click', reveal);
  notification.show();
}
