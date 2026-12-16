import { join } from 'node:path';

import { Menu, Notification, Tray, nativeImage, nativeTheme } from 'electron';

import { trayLabelsFor } from './tray-labels';

export interface CreateAppTrayOptions {
  /** Reveal and focus the main window. */
  reveal: () => void;
  /** Hide the main window. */
  hide: () => void;
  /** Quit for real; the caller sets its `isQuitting` flag first. */
  quit: () => void;
  /** Directory holding the tray glyphs (`trayTemplate*.png`, `tray-light/dark.png`). */
  iconDirectory: string;
  /** `app.getLocale()`, e.g. `zh-CN`. */
  locale: string;
  platform?: NodeJS.Platform | undefined;
}

/** A live tray plus the teardown that releases its `nativeTheme` listener. */
export interface AppTray {
  tray: Tray;
  /** Stops reacting to theme changes and destroys the tray icon. */
  dispose: () => void;
}

const MAC_TEMPLATE_ICON = 'trayTemplate.png';
/** Black glyph, for a light Windows/Linux panel. */
const LIGHT_GLYPH_ICON = 'tray-light.png';
/** White glyph, for a dark Windows/Linux panel. */
const DARK_GLYPH_ICON = 'tray-dark.png';

/**
 * Tray glyph directory. In development the main bundle lives in `out/main`, so
 * `../../resources/tray` resolves to `apps/desktop/resources/tray`; packaged
 * builds get the copy that `electron-builder.yml` places under
 * `process.resourcesPath/tray`.
 */
export function resolveTrayIconDirectory(isPackaged: boolean): string {
  return isPackaged ? join(process.resourcesPath, 'tray') : join(__dirname, '../../resources/tray');
}

function loadTrayImage(
  iconDirectory: string,
  iconName: string,
  template: boolean,
): Electron.NativeImage {
  const iconPath = join(iconDirectory, iconName);
  const image = nativeImage.createFromPath(iconPath);
  if (image.isEmpty()) {
    // A missing or unreadable glyph must fail tray creation so the caller can
    // fall back to the normal close path instead of hiding into nothing.
    throw new Error(`tray icon is missing or unreadable: ${iconPath}`);
  }
  if (template) {
    image.setTemplateImage(true);
  }
  return image;
}

/**
 * Windows and Linux panels are light or dark depending on the OS theme, so the
 * glyph colour has to follow it. macOS uses a template image that the system
 * inverts itself.
 */
function nonDarwinIconName(): string {
  return nativeTheme.shouldUseDarkColors ? DARK_GLYPH_ICON : LIGHT_GLYPH_ICON;
}

/**
 * Builds the tray icon and its menu. The returned `AppTray` must be kept
 * referenced by the caller: a garbage-collected `Tray` silently disappears from
 * the menu bar.
 *
 * On macOS a context menu is shown for any click, so the menu carries "show
 * window". On Windows and Linux a left click emits `click` and reveals.
 */
export function createAppTray(options: CreateAppTrayOptions): AppTray {
  const platform = options.platform ?? process.platform;
  const isMac = platform === 'darwin';
  const labels = trayLabelsFor(options.locale);
  const image = isMac
    ? loadTrayImage(options.iconDirectory, MAC_TEMPLATE_ICON, true)
    : loadTrayImage(options.iconDirectory, nonDarwinIconName(), false);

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

  function onThemeUpdated(): void {
    try {
      tray.setImage(loadTrayImage(options.iconDirectory, nonDarwinIconName(), false));
    } catch {
      // Keep the previous glyph: a failed reload must not crash the main process.
    }
  }

  if (!isMac) {
    nativeTheme.on('updated', onThemeUpdated);
  }

  let disposed = false;
  const dispose = (): void => {
    if (disposed) {
      return;
    }
    disposed = true;
    if (!isMac) {
      nativeTheme.removeListener('updated', onThemeUpdated);
    }
    tray.destroy();
  };

  return { tray, dispose };
}

/**
 * The notification currently on screen. Electron drops a `Notification` that is
 * garbage-collected, so it is held until it is closed or clicked.
 */
let activeHint: Notification | undefined;

/**
 * One-time hint that closing did not quit the app.
 *
 * Returns `true` only when a notification was actually shown, so the caller
 * persists "hint shown" for a notification the user could really see.
 */
export function showTrayHint(reveal: () => void, locale: string): boolean {
  if (!Notification.isSupported()) {
    return false;
  }
  const labels = trayLabelsFor(locale);
  const notification = new Notification({ title: labels.tooltip, body: labels.hintBody });
  activeHint = notification;
  const forget = (): void => {
    if (activeHint === notification) {
      activeHint = undefined;
    }
  };
  notification.on('close', forget);
  notification.on('click', () => {
    forget();
    reveal();
  });
  notification.show();
  return true;
}
