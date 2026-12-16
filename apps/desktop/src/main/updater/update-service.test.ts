import type { UpdateStatus } from '@openscout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { UpdateService, type UpdateServiceOptions, type UpdaterLike } from './update-service.ts';

const NOW = new Date('2026-12-09T00:00:00.000Z');

class FakeUpdater implements UpdaterLike {
  autoDownload = false;
  autoInstallOnAppQuit = true;
  allowPrerelease = true;
  allowDowngrade = true;
  disableWebInstaller = false;
  readonly listeners = new Map<string, (...args: unknown[]) => void>();
  readonly setFeedURL = vi.fn();
  readonly checkForUpdates = vi.fn(async (): Promise<unknown> => undefined);
  readonly quitAndInstall = vi.fn();
  readonly off = vi.fn((event: string, _listener: (...args: unknown[]) => void): void => {
    this.listeners.delete(event);
  });

  on(event: string, listener: (...args: unknown[]) => void): void {
    this.listeners.set(event, listener);
  }

  emit(event: string, payload?: unknown): void {
    this.listeners.get(event)?.(payload);
  }
}

let clock: number;

beforeEach(() => {
  vi.useFakeTimers();
  clock = NOW.getTime();
});

afterEach(() => {
  vi.useRealTimers();
});

function createService(overrides: Partial<UpdateServiceOptions> = {}) {
  const updater = new FakeUpdater();
  const statuses: UpdateStatus[] = [];
  const beforeInstall = vi.fn(async (): Promise<void> => undefined);
  const service = new UpdateService({
    updater,
    currentVersion: '0.1.0',
    platform: 'darwin',
    isPackaged: true,
    env: {},
    now: () => new Date(clock),
    random: () => 0,
    onStatus: (status) => statuses.push(status),
    beforeInstall,
    ...overrides,
  });
  return { updater, statuses, beforeInstall, service };
}

describe('disabled states', () => {
  it('disables in development without calling the updater', async () => {
    const { updater, service } = createService({ isPackaged: false });
    expect(service.getStatus()).toMatchObject({
      state: 'disabled',
      disabledReason: 'development',
    });

    service.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('disables with PI_DISABLE_UPDATES=1', () => {
    const { service } = createService({ env: { PI_DISABLE_UPDATES: '1' } });
    expect(service.getStatus()).toMatchObject({ state: 'disabled', disabledReason: 'env' });
  });

  it('disables AppImage runs without the APPIMAGE variable', () => {
    const { service } = createService({ platform: 'linux', env: {} });
    expect(service.getStatus()).toMatchObject({
      state: 'disabled',
      disabledReason: 'unsupported-platform',
    });
  });
});

describe('updater options', () => {
  it('takes over the flags electron-updater defaults to the wrong values', () => {
    const { updater } = createService();
    expect(updater).toMatchObject({
      autoDownload: true,
      // Installing on quit would swap the bundle behind the user's back.
      autoInstallOnAppQuit: false,
      // Stable channel: prereleases must stay invisible to shipped clients.
      allowPrerelease: false,
      // A manual rollback is done by reinstalling, not by a stale feed entry.
      allowDowngrade: false,
      // Every release is a full installer, so the NSIS web-installer path
      // never applies and only adds a warning per download.
      disableWebInstaller: true,
    });
  });

  it('leaves the updater untouched when updates are disabled', () => {
    const { updater, service } = createService({ isPackaged: false });
    expect(service.getStatus().state).toBe('disabled');
    expect(updater).toMatchObject({
      autoDownload: false,
      autoInstallOnAppQuit: true,
      allowPrerelease: true,
      allowDowngrade: true,
      disableWebInstaller: false,
    });
  });
});

describe('update lifecycle', () => {
  it('checks after the delay, downloads and installs after confirmation', async () => {
    const { updater, beforeInstall, service } = createService();
    service.start();

    await vi.advanceTimersByTimeAsync(15_000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    // No event arrived before the promise resolved, so the check falls through to
    // up-to-date instead of stranding the UI in `checking`.
    expect(service.getStatus()).toMatchObject({ state: 'up-to-date' });

    updater.emit('update-available', {
      version: '0.2.0',
      releaseNotes: '<b>Fixes</b> &amp; retries',
    });
    expect(service.getStatus()).toMatchObject({
      state: 'downloading',
      availableVersion: '0.2.0',
      releaseUrl: 'https://github.com/luozhouyang/openscout/releases/tag/v0.2.0',
      releaseNotes: 'Fixes & retries',
    });

    updater.emit('download-progress', {
      percent: 42,
      transferred: 42,
      total: 100,
      bytesPerSecond: 10,
    });
    expect(service.getStatus().progress?.percent).toBe(42);

    updater.emit('update-downloaded', { version: '0.2.0' });
    expect(service.getStatus()).toMatchObject({ state: 'downloaded', installable: true });

    await expect(service.install()).resolves.toEqual({ ok: true });
    expect(beforeInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
  });

  it('becomes up-to-date when no update is available', async () => {
    const { updater, service } = createService();
    updater.checkForUpdates.mockImplementation(async () => {
      updater.emit('update-not-available');
      return undefined;
    });

    await expect(service.check()).resolves.toMatchObject({ state: 'up-to-date' });
  });

  it('records checkedAt when a check resolves without any event', async () => {
    const { service } = createService();

    const status = await service.check();
    expect(status).toMatchObject({ state: 'up-to-date', checkedAt: NOW.toISOString() });
  });

  it('does not restart a check that is still in flight', async () => {
    const { updater, service } = createService();
    let release: (() => void) | undefined;
    updater.checkForUpdates.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const first = service.check();
    expect(service.getStatus().state).toBe('checking');

    await expect(service.check()).resolves.toMatchObject({ state: 'checking' });
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);

    release?.();
    await first;
  });

  it('does not restart a download with a manual check', async () => {
    const { updater, service } = createService();
    updater.emit('update-available', { version: '0.2.0' });

    await expect(service.check()).resolves.toMatchObject({ state: 'downloading' });
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('ignores progress events unless a download is in progress', () => {
    const { updater, service } = createService();

    updater.emit('download-progress', {
      percent: 50,
      transferred: 50,
      total: 100,
      bytesPerSecond: 1,
    });
    expect(service.getStatus()).toMatchObject({ state: 'idle' });
    expect(service.getStatus().progress).toBeUndefined();

    updater.emit('update-available', { version: '0.2.0' });
    updater.emit('update-downloaded', { version: '0.2.0' });
    updater.emit('download-progress', {
      percent: 10,
      transferred: 10,
      total: 100,
      bytesPerSecond: 1,
    });
    expect(service.getStatus()).toMatchObject({ state: 'downloaded' });
    expect(service.getStatus().progress?.percent).toBe(100);
  });

  it('ignores a duplicate update-available for the version already in flight', () => {
    const { updater, statuses, service } = createService();

    updater.emit('update-available', { version: '0.2.0' });
    const afterFirst = statuses.length;
    clock += 1_000;
    updater.emit('update-available', { version: '0.2.0' });
    expect(statuses.length).toBe(afterFirst);

    updater.emit('update-downloaded', { version: '0.2.0' });
    const afterDownloaded = statuses.length;
    updater.emit('update-available', { version: '0.2.0' });
    expect(statuses.length).toBe(afterDownloaded);
    expect(service.getStatus().state).toBe('downloaded');
  });

  it('clears the previous snapshot when a new check starts', async () => {
    const { updater, statuses, service } = createService();

    updater.emit('update-available', { version: '0.2.0', releaseNotes: '<b>notes</b>' });
    updater.emit('download-progress', {
      percent: 42,
      transferred: 42,
      total: 100,
      bytesPerSecond: 1,
    });
    updater.emit('error', Object.assign(new Error('offline'), { code: 'ENOTFOUND' }));
    expect(service.getStatus()).toMatchObject({
      state: 'error',
      availableVersion: '0.2.0',
      releaseNotes: 'notes',
    });

    await service.check();

    const checking = statuses.find((status) => status.state === 'checking');
    expect(checking).toBeDefined();
    expect(checking?.error).toBeUndefined();
    expect(checking?.progress).toBeUndefined();
    expect(checking?.releaseNotes).toBeUndefined();
    expect(checking?.availableVersion).toBeUndefined();
    expect(checking?.releaseUrl).toBeUndefined();
  });

  it('deduplicates concurrent checks', async () => {
    const { updater, service } = createService();
    let release: (() => void) | undefined;
    updater.checkForUpdates.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const first = service.check();
    const second = service.check();
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);

    release?.();
    await Promise.all([first, second]);
  });

  it('throttles progress to one push per 500ms or 1 percent', async () => {
    const { updater, service } = createService();
    updater.emit('update-available', { version: '0.2.0' });

    updater.emit('download-progress', {
      percent: 10,
      transferred: 10,
      total: 100,
      bytesPerSecond: 1,
    });
    updater.emit('download-progress', {
      percent: 10.5,
      transferred: 11,
      total: 100,
      bytesPerSecond: 1,
    });
    expect(service.getStatus().progress?.percent).toBe(10);

    clock += 600;
    updater.emit('download-progress', {
      percent: 10.5,
      transferred: 11,
      total: 100,
      bytesPerSecond: 1,
    });
    expect(service.getStatus().progress?.percent).toBe(10.5);
  });

  it('maps network and missing-release errors', () => {
    const { updater, service } = createService();

    updater.emit('error', Object.assign(new Error('offline'), { code: 'ENOTFOUND' }));
    expect(service.getStatus()).toMatchObject({
      state: 'error',
      error: { kind: 'network', code: 'ENOTFOUND', retryable: true },
    });

    updater.emit(
      'error',
      Object.assign(new Error('nothing published'), { code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' }),
    );
    expect(service.getStatus().state).toBe('up-to-date');
  });

  it.each(['ERR_UPDATER_CHANNEL_FILE_NOT_FOUND', 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND'])(
    'treats %s as up-to-date instead of a failure',
    (code) => {
      const { updater, service } = createService();

      updater.emit('error', Object.assign(new Error('nothing published'), { code }));

      expect(service.getStatus()).toMatchObject({ state: 'up-to-date' });
      expect(service.getStatus().error).toBeUndefined();
    },
  );

  it('treats a plain latest-version-not-found as up-to-date', () => {
    const { updater, service } = createService();

    updater.emit(
      'error',
      Object.assign(new Error('No published versions on GitHub'), {
        code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND',
      }),
    );

    expect(service.getStatus()).toMatchObject({ state: 'up-to-date' });
    expect(service.getStatus().error).toBeUndefined();
  });

  it('maps a network-wrapped latest-version-not-found to a retryable network error', () => {
    const { updater, service } = createService();

    updater.emit(
      'error',
      Object.assign(
        new Error('ERR_UPDATER_LATEST_VERSION_NOT_FOUND: getaddrinfo ENOTFOUND github.com'),
        { code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND' },
      ),
    );

    expect(service.getStatus()).toMatchObject({
      state: 'error',
      error: {
        kind: 'network',
        code: 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND',
        retryable: true,
      },
    });
  });

  it('does not install unless downloaded', async () => {
    const { updater, service } = createService();
    await expect(service.install()).resolves.toEqual({ ok: false });
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
  });
});

describe('install teardown', () => {
  function markDownloaded(updater: FakeUpdater): void {
    updater.emit('update-available', { version: '0.2.0' });
    updater.emit('update-downloaded', { version: '0.2.0' });
  }

  it('reports a failed install when beforeInstall rejects and never quits', async () => {
    const { updater, beforeInstall, service } = createService();
    markDownloaded(updater);
    beforeInstall.mockRejectedValueOnce(
      Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }),
    );

    await expect(service.install()).resolves.toEqual({ ok: false });

    expect(beforeInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    const status = service.getStatus();
    expect(status.state).toBe('error');
    expect(status.installable).toBe(false);
    expect(status.error).toBeDefined();
    expect(status.error?.code.length ?? 0).toBeGreaterThan(0);
    expect(status.error?.code).toBe('EACCES');
  });

  it('fails the install with an unknown code when the rejection carries none', async () => {
    const { updater, beforeInstall, service } = createService();
    markDownloaded(updater);
    beforeInstall.mockRejectedValueOnce(new Error('teardown exploded'));

    await expect(service.install()).resolves.toEqual({ ok: false });

    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    const status = service.getStatus();
    expect(status.state).toBe('error');
    expect(status.error?.code).toBe('ERR_UPDATER_UNKNOWN');
  });

  it('invokes beforeInstall and quitAndInstall once for concurrent installs', async () => {
    const { updater, beforeInstall, service } = createService();
    markDownloaded(updater);
    let release: (() => void) | undefined;
    beforeInstall.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );

    const first = service.install();
    const second = service.install();

    expect(beforeInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    release?.();
    const results = await Promise.all([first, second]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(beforeInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
    expect(updater.quitAndInstall).toHaveBeenCalledWith(false, true);
    expect(service.getStatus().state).toBe('downloaded');
  });
});

describe('feed seam', () => {
  it('applies a feed URL once when provided', () => {
    const { updater, service } = createService({ feedUrl: 'https://cdn.example.com/pi' });
    service.start();
    expect(updater.setFeedURL).toHaveBeenCalledWith('https://cdn.example.com/pi');
  });

  it('leaves the default feed alone when no URL is provided', () => {
    const { updater, service } = createService();
    service.start();
    expect(updater.setFeedURL).not.toHaveBeenCalled();
  });
});

describe('scheduling and disposal', () => {
  it('schedules the next check after a completed check', async () => {
    const { updater, service } = createService();
    await service.check();
    updater.emit('update-not-available');

    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1_000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('keeps scheduling when a periodic timer fires mid-download', async () => {
    const { updater, service } = createService();
    service.start();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);

    updater.emit('update-available', { version: '0.2.0' });
    expect(service.getStatus().state).toBe('downloading');

    // The periodic tick lands while the download is still in flight.
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1_000 + 1);
    expect(service.getStatus().state).toBe('downloading');
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(1);

    // The rescheduled timer survives and triggers the next check.
    updater.emit('update-not-available');
    await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1_000 + 1);
    expect(updater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('stops scheduling after dispose', async () => {
    const { updater, service } = createService();
    service.start();
    service.dispose();

    await vi.advanceTimersByTimeAsync(60 * 60 * 1_000);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  });

  it('detaches every subscribed listener on dispose', () => {
    const { updater, service } = createService();
    const subscribed = [...updater.listeners.keys()];
    expect(subscribed.sort()).toEqual([
      'download-progress',
      'error',
      'update-available',
      'update-downloaded',
      'update-not-available',
    ]);

    service.dispose();

    expect(updater.off).toHaveBeenCalledTimes(subscribed.length);
    for (const event of subscribed) {
      expect(updater.off).toHaveBeenCalledWith(event, expect.any(Function));
    }
    expect(updater.listeners.size).toBe(0);
  });
});
