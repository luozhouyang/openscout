import { spawn } from 'node:child_process';
import { resolve } from 'node:path';

import { BrowserWindow, Menu, Tray, app, dialog, nativeImage, shell } from 'electron';

import {
  callDaemon,
  defaultUserDataDir,
  isProcessAlive,
  readDaemonState,
  resolveDaemonBinPath,
  resolveNodeExecutable,
  resolveTrayIconPath,
  type DaemonState,
} from './daemon.js';

interface AutoStartStatus {
  enabled: boolean;
  supported: boolean;
  path?: string;
}

let mainWindow: BrowserWindow | undefined;
let tray: Tray | undefined;
let isQuitting = false;
let daemonState: DaemonState | undefined;

function showMainWindow(): void {
  if (mainWindow === undefined || mainWindow.isDestroyed()) {
    if (daemonState !== undefined) createMainWindow(daemonState);
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createMainWindow(state: DaemonState): void {
  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'OpenScout',
    backgroundColor: '#0f172a',
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;
  window.once('ready-to-show', () => {
    window.show();
  });
  window.on('close', (event) => {
    if (!isQuitting && tray !== undefined) {
      event.preventDefault();
      window.hide();
    }
  });
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = undefined;
  });
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    try {
      const target = new URL(url);
      const base = new URL(state.url);
      if (target.origin !== base.origin) {
        event.preventDefault();
        if (target.protocol === 'http:' || target.protocol === 'https:') {
          void shell.openExternal(url);
        }
      }
    } catch {
      event.preventDefault();
    }
  });
  void window.loadURL(state.authUrl);
}

function spawnDaemon(dataDir: string): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const node = resolveNodeExecutable();
    const bin = resolveDaemonBinPath();
    const child = spawn(node, [bin, 'serve', '--no-open', '--data-dir', dataDir], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
      windowsHide: true,
    });
    let spawnError: Error | undefined;
    child.once('error', (error) => {
      spawnError = error;
    });
    child.unref();
    const startedAt = Date.now();
    const timer = setInterval(() => {
      const state = readDaemonState(dataDir);
      if (state !== undefined && isProcessAlive(state.pid)) {
        clearInterval(timer);
        resolvePromise();
        return;
      }
      if (spawnError !== undefined) {
        clearInterval(timer);
        reject(spawnError);
        return;
      }
      if (Date.now() - startedAt > 30_000) {
        clearInterval(timer);
        reject(new Error('Timed out waiting for the OpenScout daemon to start'));
      }
    }, 200);
  });
}

async function ensureDaemon(dataDir: string): Promise<DaemonState> {
  const existing = readDaemonState(dataDir);
  if (existing !== undefined && isProcessAlive(existing.pid)) {
    return existing;
  }
  await spawnDaemon(dataDir);
  const state = readDaemonState(dataDir);
  if (state === undefined) {
    throw new Error('OpenScout daemon started without a state file');
  }
  return state;
}

async function readAutoStart(state: DaemonState): Promise<AutoStartStatus> {
  try {
    return await callDaemon<AutoStartStatus>(state, 'autostart.get');
  } catch {
    return { enabled: false, supported: false };
  }
}

function rebuildTrayMenu(state: DaemonState): void {
  if (tray === undefined) return;
  void readAutoStart(state).then((status) => {
    if (tray === undefined) return;
    const menu = Menu.buildFromTemplate([
      {
        label: '显示 OpenScout',
        click: () => showMainWindow(),
      },
      {
        label: '在浏览器中打开',
        click: () => {
          void shell.openExternal(state.url);
        },
      },
      { type: 'separator' },
      {
        label: '开机启动',
        type: 'checkbox',
        checked: status.enabled,
        enabled: status.supported,
        click: (item) => {
          void (async () => {
            try {
              await callDaemon(state, 'autostart.set', { enabled: item.checked });
            } catch (error) {
              dialog.showErrorBox(
                'OpenScout',
                error instanceof Error ? error.message : String(error),
              );
            }
            rebuildTrayMenu(state);
          })();
        },
      },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  });
}

function createTray(state: DaemonState): void {
  const iconPath = resolveTrayIconPath(
    process.platform === 'darwin' ? 'trayTemplate.png' : 'tray-light.png',
  );
  let image = nativeImage.createFromPath(iconPath);
  if (process.platform === 'darwin') image.setTemplateImage(true);
  if (image.isEmpty()) {
    image = nativeImage.createEmpty();
  }
  tray = new Tray(image);
  tray.setToolTip('OpenScout');
  tray.on('click', () => showMainWindow());
  rebuildTrayMenu(state);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.setName('OpenScout');
  app.on('second-instance', () => showMainWindow());

  app
    .whenReady()
    .then(async () => {
      const dataDir =
        process.env['OPEN_SCOUT_DATA_DIR'] !== undefined
          ? resolve(process.env['OPEN_SCOUT_DATA_DIR'])
          : defaultUserDataDir();
      daemonState = await ensureDaemon(dataDir);
      createMainWindow(daemonState);
      createTray(daemonState);
    })
    .catch((error: unknown) => {
      dialog.showErrorBox('OpenScout', error instanceof Error ? error.message : String(error));
      isQuitting = true;
      app.quit();
    });

  app.on('activate', () => showMainWindow());
  app.on('before-quit', () => {
    isQuitting = true;
  });
  app.on('window-all-closed', () => {
    // Keep the app alive in the tray so the daemon and window can be reopened.
  });
}
