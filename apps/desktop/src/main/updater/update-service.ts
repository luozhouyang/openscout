import type { AppInfo, UpdateError, UpdateProgress, UpdateStatus } from '@openscout/contracts';

const DEFAULT_FIRST_CHECK_DELAY_MS = 15_000;
const DEFAULT_CHECK_INTERVAL_MS = 4 * 60 * 60 * 1_000;
const MAX_JITTER_MS = 30 * 60 * 1_000;
const MAX_RELEASE_NOTES_LENGTH = 4_000;
const PROGRESS_MIN_INTERVAL_MS = 500;
const PROGRESS_MIN_PERCENT_DELTA = 1;
const DEFAULT_RELEASE_BASE_URL = 'https://github.com/luozhouyang/openscout';

export interface UpdaterLike {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowPrerelease: boolean;
  allowDowngrade: boolean;
  /**
   * NSIS only. Every release we ship is a full (offline) installer, so the
   * web-installer download path never applies; leaving it enabled makes
   * electron-updater log a warning on every Windows download.
   */
  disableWebInstaller: boolean;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off?(event: string, listener: (...args: unknown[]) => void): void;
  checkForUpdates(): Promise<unknown>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  setFeedURL?(url: string): void;
}

export interface UpdateServiceOptions {
  updater: UpdaterLike;
  currentVersion: string;
  platform: AppInfo['platform'];
  isPackaged: boolean;
  env: Record<string, string | undefined>;
  now?: () => Date;
  random?: () => number;
  firstCheckDelayMs?: number;
  checkIntervalMs?: number;
  releaseBaseUrl?: string;
  /** Reserved: nothing sets this in this phase. */
  feedUrl?: string;
  onStatus: (status: UpdateStatus) => void;
  beforeInstall: () => Promise<void>;
  openExternal?: (url: string) => Promise<void>;
}

type StatusPatch = { [K in keyof UpdateStatus]?: UpdateStatus[K] | undefined };

function errorCodeOf(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return code;
    }
  }
  return 'ERR_UPDATER_UNKNOWN';
}

const NETWORK_MESSAGE_PATTERN =
  /ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONN|socket hang up|getaddrinfo|HTTP_ERROR|status code 5\d\d/iu;

function errorMessageOf(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') {
      return message;
    }
  }
  return '';
}

function errorKind(code: string): UpdateError['kind'] {
  if (/SIGNATURE|CHECKSUM|SHA512|INTEGRITY/u.test(code)) {
    return 'integrity';
  }
  if (/INSTALL|EACCES|EPERM|ENOSPC/u.test(code)) {
    return 'install';
  }
  if (/NETWORK|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONN|HTTP_ERROR/u.test(code)) {
    return 'network';
  }
  return 'unknown';
}

function kindMessage(kind: UpdateError['kind']): string {
  switch (kind) {
    case 'network':
      return 'The update server could not be reached.';
    case 'integrity':
      return 'The downloaded update failed verification. Download it manually from the release page.';
    case 'install':
      return 'The update could not be installed. Download it manually from the release page.';
    case 'unknown':
      return 'The update failed. Try again later.';
  }
}

function versionOf(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const version = (value as { version?: unknown }).version;
  return typeof version === 'string' && version.length > 0 ? version.replace(/^v/u, '') : undefined;
}

function releaseNotesOf(value: unknown): string | undefined {
  const raw = (() => {
    if (typeof value !== 'object' || value === null) {
      return undefined;
    }
    const notes = (value as { releaseNotes?: unknown }).releaseNotes;
    if (typeof notes === 'string') {
      return notes;
    }
    if (Array.isArray(notes)) {
      return notes
        .map((entry) => {
          if (typeof entry !== 'object' || entry === null) {
            return undefined;
          }
          const note = (entry as { note?: unknown }).note;
          return typeof note === 'string' ? note : undefined;
        })
        .filter((entry): entry is string => entry !== undefined)
        .join('\n\n');
    }
    return undefined;
  })();

  if (raw === undefined) {
    return undefined;
  }
  const text = raw
    .replace(/<[^>]*>/gu, ' ')
    .replace(/&amp;/gu, '&')
    .replace(/&lt;/gu, '<')
    .replace(/&gt;/gu, '>')
    .replace(/&quot;/gu, '"')
    .replace(/&#39;/gu, "'")
    .replace(/\s+/gu, ' ')
    .trim();
  return text.length === 0 ? undefined : text.slice(0, MAX_RELEASE_NOTES_LENGTH);
}

function progressOf(value: unknown): UpdateProgress | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const percent = record['percent'];
  if (typeof percent !== 'number' || !Number.isFinite(percent)) {
    return undefined;
  }
  const numberOrZero = (input: unknown): number =>
    typeof input === 'number' && Number.isFinite(input) ? Math.max(0, input) : 0;
  return {
    percent: Math.min(100, Math.max(0, percent)),
    transferred: numberOrZero(record['transferred']),
    total: numberOrZero(record['total']),
    bytesPerSecond: numberOrZero(record['bytesPerSecond']),
  };
}

export class UpdateService {
  readonly #options: UpdateServiceOptions;
  readonly #now: () => Date;
  readonly #random: () => number;
  #status: UpdateStatus;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #disposed = false;
  #checking = false;
  #installStarted = false;
  #lastProgressAt: number | undefined;
  #lastProgressPercent = -1;
  readonly #listeners: Array<[event: string, listener: (...args: unknown[]) => void]> = [];

  constructor(options: UpdateServiceOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
    this.#random = options.random ?? Math.random;
    const disabledReason = this.#disabledReason();
    this.#status = {
      state: disabledReason === undefined ? 'idle' : 'disabled',
      currentVersion: options.currentVersion,
      installable: false,
      channel: 'stable',
      ...(disabledReason === undefined ? {} : { disabledReason }),
    };
    if (disabledReason !== undefined) {
      return;
    }
    options.updater.autoDownload = true;
    options.updater.autoInstallOnAppQuit = false;
    options.updater.allowPrerelease = false;
    options.updater.allowDowngrade = false;
    options.updater.disableWebInstaller = true;
    this.#bindEvents();
  }

  getStatus(): UpdateStatus {
    return this.#status;
  }

  start(): void {
    if (this.#disposed || this.#status.state === 'disabled') {
      return;
    }
    const feedUrl = this.#options.feedUrl;
    if (feedUrl !== undefined) {
      this.#options.updater.setFeedURL?.(feedUrl);
    }
    this.#schedule(this.#options.firstCheckDelayMs ?? DEFAULT_FIRST_CHECK_DELAY_MS);
  }

  async check(): Promise<UpdateStatus> {
    if (
      this.#disposed ||
      this.#status.state === 'disabled' ||
      this.#status.state === 'downloaded'
    ) {
      return this.#status;
    }
    if (this.#status.state === 'checking' || this.#status.state === 'downloading') {
      // A periodic timer can fire mid-check/mid-download. Reschedule here so the
      // early return does not silently end the automatic check loop.
      this.#scheduleNext();
      return this.#status;
    }
    if (this.#checking) {
      return this.#status;
    }

    this.#checking = true;
    this.#clearTimer();
    this.#replace({
      state: 'checking',
      error: undefined,
      progress: undefined,
      releaseNotes: undefined,
      availableVersion: undefined,
      releaseUrl: undefined,
    });

    try {
      // Terminal states come from the updater events (available / not available /
      // error). electron-updater emits them before this promise resolves, so a
      // still-`checking` state here means no event will arrive: treat it as
      // up-to-date rather than stranding the UI in `checking`.
      await this.#options.updater.checkForUpdates();
      if (this.#state() === 'checking') {
        this.#replace({ state: 'up-to-date', checkedAt: this.#isoNow(), installable: false });
      }
    } catch (error) {
      this.#fail(error);
    } finally {
      this.#checking = false;
      this.#scheduleNext();
    }

    return this.#status;
  }

  async install(): Promise<{ ok: boolean }> {
    if (this.#disposed || this.#status.state !== 'downloaded' || this.#installStarted) {
      return { ok: false };
    }

    this.#installStarted = true;
    try {
      await this.#options.beforeInstall();
    } catch (error) {
      this.#installStarted = false;
      this.#fail(error);
      return { ok: false };
    }

    this.#options.updater.quitAndInstall(false, true);
    return { ok: true };
  }

  async openReleasePage(): Promise<{ ok: boolean }> {
    const openExternal = this.#options.openExternal;
    if (openExternal === undefined) {
      return { ok: false };
    }
    const url = this.#status.releaseUrl ?? `${this.#releaseBase()}/releases`;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false };
    }
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return { ok: false };
    }
    try {
      await openExternal(parsed.toString());
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#clearTimer();
    for (const [event, listener] of this.#listeners) {
      this.#options.updater.off?.(event, listener);
    }
    this.#listeners.length = 0;
  }

  #state(): UpdateStatus['state'] {
    return this.#status.state;
  }

  #bindEvents(): void {
    const updater = this.#options.updater;
    const subscribe = (event: string, listener: (...args: unknown[]) => void): void => {
      updater.on(event, listener);
      this.#listeners.push([event, listener]);
    };
    subscribe('update-available', (info) => {
      this.#onAvailable(info);
    });
    subscribe('download-progress', (progress) => {
      this.#onProgress(progress);
    });
    subscribe('update-downloaded', (info) => {
      this.#onDownloaded(info);
    });
    subscribe('update-not-available', () => {
      this.#onNotAvailable();
    });
    subscribe('error', (error) => {
      this.#fail(error);
    });
  }

  #onAvailable(info: unknown): void {
    const version = versionOf(info);
    if (version === undefined) {
      this.#fail(
        Object.assign(new Error('Updater reported an invalid version'), {
          code: 'ERR_UPDATER_INVALID_VERSION',
        }),
      );
      return;
    }
    if (
      (this.#status.state === 'downloading' || this.#status.state === 'downloaded') &&
      this.#status.availableVersion === version
    ) {
      return;
    }
    this.#replace({
      state: 'downloading',
      availableVersion: version,
      releaseUrl: `${this.#releaseBase()}/releases/tag/v${version}`,
      releaseNotes: releaseNotesOf(info),
      checkedAt: this.#isoNow(),
      installable: false,
      error: undefined,
    });
  }

  #onProgress(value: unknown): void {
    if (this.#status.state !== 'downloading') {
      return;
    }
    const progress = progressOf(value);
    if (progress === undefined) {
      return;
    }
    const now = this.#now().getTime();
    if (
      this.#lastProgressAt !== undefined &&
      now - this.#lastProgressAt < PROGRESS_MIN_INTERVAL_MS &&
      progress.percent - this.#lastProgressPercent < PROGRESS_MIN_PERCENT_DELTA
    ) {
      return;
    }
    this.#lastProgressAt = now;
    this.#lastProgressPercent = progress.percent;
    this.#replace({ state: 'downloading', progress });
  }

  #onDownloaded(info: unknown): void {
    const version = versionOf(info) ?? this.#status.availableVersion;
    this.#replace({
      state: 'downloaded',
      installable: true,
      checkedAt: this.#isoNow(),
      progress: {
        percent: 100,
        transferred: this.#status.progress?.total ?? 0,
        total: this.#status.progress?.total ?? 0,
        bytesPerSecond: 0,
      },
      ...(version === undefined ? {} : { availableVersion: version }),
    });
  }

  #onNotAvailable(): void {
    this.#replace({
      state: 'up-to-date',
      checkedAt: this.#isoNow(),
      installable: false,
      availableVersion: undefined,
      releaseUrl: undefined,
      releaseNotes: undefined,
      progress: undefined,
      error: undefined,
    });
  }

  #fail(error: unknown): void {
    const code = errorCodeOf(error);
    const latestVersionNotFound = code === 'ERR_UPDATER_LATEST_VERSION_NOT_FOUND';
    // electron-updater's GitHubProvider wraps request failures in
    // ERR_UPDATER_LATEST_VERSION_NOT_FOUND, so the code alone cannot mean
    // "up to date": only a plain message may. Network-shaped messages are real
    // failures and stay retryable instead of reporting a false "up to date".
    const wrappedNetworkFailure =
      latestVersionNotFound && NETWORK_MESSAGE_PATTERN.test(errorMessageOf(error));
    if (
      !wrappedNetworkFailure &&
      (code === 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' ||
        code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND' ||
        latestVersionNotFound)
    ) {
      this.#replace({
        state: 'up-to-date',
        checkedAt: this.#isoNow(),
        installable: false,
        progress: undefined,
        error: undefined,
      });
      return;
    }
    const kind: UpdateError['kind'] = wrappedNetworkFailure ? 'network' : errorKind(code);
    this.#replace({
      state: 'error',
      checkedAt: this.#isoNow(),
      installable: false,
      progress: undefined,
      error: {
        kind,
        code,
        message: kindMessage(kind),
        retryable: kind === 'network' || kind === 'unknown',
      },
    });
  }

  #disabledReason(): UpdateStatus['disabledReason'] {
    if (this.#options.env['PI_DISABLE_UPDATES'] === '1') {
      return 'env';
    }
    if (!this.#options.isPackaged) {
      return 'development';
    }
    if (this.#options.platform === 'linux' && (this.#options.env['APPIMAGE'] ?? '') === '') {
      return 'unsupported-platform';
    }
    return undefined;
  }

  #replace(patch: StatusPatch): void {
    if (this.#disposed) {
      return;
    }
    const next = { ...this.#status, ...patch } as UpdateStatus;
    const mutable = next as unknown as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) {
        delete mutable[key];
      }
    }
    this.#status = next;
    this.#options.onStatus(next);
  }

  #scheduleNext(): void {
    if (
      this.#disposed ||
      this.#status.state === 'disabled' ||
      this.#status.state === 'downloaded'
    ) {
      return;
    }
    const interval = this.#options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS;
    const jitter = Math.floor(this.#random() * MAX_JITTER_MS);
    this.#schedule(interval + jitter);
  }

  #schedule(delayMs: number): void {
    this.#clearTimer();
    this.#timer = setTimeout(() => {
      this.#timer = undefined;
      void this.check();
    }, delayMs);
  }

  #clearTimer(): void {
    if (this.#timer !== undefined) {
      clearTimeout(this.#timer);
      this.#timer = undefined;
    }
  }

  #releaseBase(): string {
    return (this.#options.releaseBaseUrl ?? DEFAULT_RELEASE_BASE_URL).replace(/\/+$/u, '');
  }

  #isoNow(): string {
    return this.#now().toISOString();
  }
}
