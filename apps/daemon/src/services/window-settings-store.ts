import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Persisted desktop window behaviour.
 *
 * `<userData>/window-settings.json`:
 *
 * ```json
 * { "version": 1, "closeToTray": true, "trayHintShown": false }
 * ```
 *
 * `closeToTray` is the user preference (default on). `trayHintShown` is
 * main-process bookkeeping for the one-time "still running" notification and is
 * deliberately not part of the IPC contract.
 *
 * Writes are atomic and serialized, and the file is written with mode `0600`.
 * A missing or corrupt file reads as the defaults: a window preference is never
 * worth blocking startup over, and the defaults are the safe choice.
 */

/** The subset of `node:fs/promises` this store uses (injectable for tests). */
export interface WindowSettingsFileSystem {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
}

export interface WindowSettingsStoreOptions {
  /** Usually `<userData>/window-settings.json`. */
  filePath: string;
  fs?: WindowSettingsFileSystem | undefined;
}

export interface WindowSettingsFile {
  version: 1;
  closeToTray: boolean;
  trayHintShown: boolean;
}

/** Partial update; omitted fields keep their stored value. */
export interface WindowSettingsPatch {
  closeToTray?: boolean | undefined;
  trayHintShown?: boolean | undefined;
}

const FILE_VERSION = 1;

const FILE_MODE = 0o600;

function defaultSettings(): WindowSettingsFile {
  return { version: FILE_VERSION, closeToTray: true, trayHintShown: false };
}

const nodeFileSystem: WindowSettingsFileSystem = {
  readFile: (path, encoding) => readFile(path, encoding),
  writeFile: (path, data, options) => writeFile(path, data, options),
  rename: (source, destination) => rename(source, destination),
  chmod: (path, mode) => chmod(path, mode),
  mkdir: async (path, options) => mkdir(path, options),
  unlink: (path) => unlink(path),
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Accepts only the documented shape; anything else falls back to defaults. */
function parseSettings(value: unknown): WindowSettingsFile | undefined {
  if (!isPlainObject(value) || value['version'] !== FILE_VERSION) {
    return undefined;
  }
  const closeToTray = value['closeToTray'];
  const trayHintShown = value['trayHintShown'];
  if (typeof closeToTray !== 'boolean' || typeof trayHintShown !== 'boolean') {
    return undefined;
  }
  return { version: FILE_VERSION, closeToTray, trayHintShown };
}

export class WindowSettingsStore {
  readonly #filePath: string;
  readonly #fs: WindowSettingsFileSystem;
  /** Tail of the mutation queue; always settles, so a failure cannot wedge it. */
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: WindowSettingsStoreOptions) {
    this.#filePath = options.filePath;
    this.#fs = options.fs ?? nodeFileSystem;
  }

  async get(): Promise<WindowSettingsFile> {
    return { ...(await this.#load()) };
  }

  async update(patch: WindowSettingsPatch): Promise<WindowSettingsFile> {
    return this.#withMutation(async () => {
      const current = await this.#load();
      const next: WindowSettingsFile = {
        version: FILE_VERSION,
        closeToTray: patch.closeToTray ?? current.closeToTray,
        trayHintShown: patch.trayHintShown ?? current.trayHintShown,
      };
      await this.#persist(next);
      return { ...next };
    });
  }

  async #withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #load(): Promise<WindowSettingsFile> {
    let raw: string;
    try {
      raw = await this.#fs.readFile(this.#filePath, 'utf8');
    } catch {
      return defaultSettings();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return defaultSettings();
    }
    return parseSettings(parsed) ?? defaultSettings();
  }

  async #persist(settings: WindowSettingsFile): Promise<void> {
    await this.#fs.mkdir(dirname(this.#filePath), { recursive: true });

    const temporaryPath = `${this.#filePath}.${randomUUID()}.tmp`;
    try {
      await this.#fs.writeFile(temporaryPath, JSON.stringify(settings), { mode: FILE_MODE });
      await this.#fs.chmod(temporaryPath, FILE_MODE);
      await this.#fs.rename(temporaryPath, this.#filePath);
      await this.#fs.chmod(this.#filePath, FILE_MODE);
    } catch (error) {
      await this.#fs.unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }
}
