/**
 * Tray copy. The tray lives in the main process and cannot read the renderer's
 * i18n catalog, so it follows `app.getLocale()` with the same two languages.
 */
export interface TrayLabels {
  tooltip: string;
  show: string;
  hide: string;
  quit: string;
  /** Body of the one-time "still running" notification. */
  hintBody: string;
}

const ZH: TrayLabels = {
  tooltip: 'Product Intelligence',
  show: '显示主窗口',
  hide: '隐藏窗口',
  quit: '退出',
  hintBody: '仍在后台运行，点击托盘图标可恢复窗口。',
};

const EN: TrayLabels = {
  tooltip: 'Product Intelligence',
  show: 'Show window',
  hide: 'Hide window',
  quit: 'Quit',
  hintBody: 'Still running in the background. Click the tray icon to reopen the window.',
};

export function trayLabelsFor(locale: string): TrayLabels {
  return locale.toLowerCase().startsWith('zh') ? ZH : EN;
}
