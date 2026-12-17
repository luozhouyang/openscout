import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Persisted Agent Skills settings (architecture §17.4).
 *
 * The catalog reads skill files from disk but never writes them: the only
 * mutable state is whether a skill is enabled, whether global roots are scanned
 * at all, and which extra roots the user added. All of it lives in
 * `<userData>/skill-settings.json`:
 *
 * ```json
 * { "version": 1, "scanGlobal": true, "roots": [], "skills": { "global:agents:foo": { "enabled": true } } }
 * ```
 *
 * The file is written atomically with mode `0600`. A missing OR corrupt file
 * falls back to defaults: unlike provider settings, a skills preference is not
 * worth blocking a research run over, and the defaults are the safe choice
 * (built-ins enabled, global skills disabled).
 */

/** The subset of `node:fs/promises` this store uses (injectable for tests). */
export interface SkillSettingsFileSystem {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
}

export interface SkillSettingsStoreOptions {
  /** Usually `<userData>/skill-settings.json`. */
  filePath: string;
  fs?: SkillSettingsFileSystem | undefined;
}

export interface SkillSettings {
  version: 1;
  scanGlobal: boolean;
  roots: string[];
  skills: Record<string, { enabled: boolean }>;
}

const FILE_VERSION = 1;

const FILE_MODE = 0o600;

function defaultSettings(): SkillSettings {
  return { version: FILE_VERSION, scanGlobal: true, roots: [], skills: {} };
}

function cloneSettings(settings: SkillSettings): SkillSettings {
  return {
    version: FILE_VERSION,
    scanGlobal: settings.scanGlobal,
    roots: [...settings.roots],
    skills: Object.fromEntries(
      Object.entries(settings.skills).map(([id, entry]) => [id, { enabled: entry.enabled }]),
    ),
  };
}

const nodeFileSystem: SkillSettingsFileSystem = {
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
function parseSettings(value: unknown): SkillSettings | undefined {
  if (!isPlainObject(value) || value['version'] !== FILE_VERSION) {
    return undefined;
  }
  if (typeof value['scanGlobal'] !== 'boolean') {
    return undefined;
  }
  if (!Array.isArray(value['roots']) || !value['roots'].every((root) => typeof root === 'string')) {
    return undefined;
  }
  if (!isPlainObject(value['skills'])) {
    return undefined;
  }

  const skills: Record<string, { enabled: boolean }> = {};
  for (const [id, entry] of Object.entries(value['skills'])) {
    if (isPlainObject(entry) && typeof entry['enabled'] === 'boolean') {
      skills[id] = { enabled: entry['enabled'] };
    }
  }
  return {
    version: FILE_VERSION,
    scanGlobal: value['scanGlobal'],
    roots: [...(value['roots'] as string[])],
    skills,
  };
}

export class SkillSettingsStore {
  readonly #filePath: string;
  readonly #fs: SkillSettingsFileSystem;
  /** Tail of the mutation queue; always settles, so a failure cannot wedge it. */
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: SkillSettingsStoreOptions) {
    this.#filePath = options.filePath;
    this.#fs = options.fs ?? nodeFileSystem;
  }

  async getSettings(): Promise<SkillSettings> {
    return cloneSettings(await this.#load());
  }

  /** Toggles one skill. Unknown ids are stored so a root can be re-enabled later. */
  async setEnabled(id: string, enabled: boolean): Promise<void> {
    return this.#withMutation(async () => {
      const settings = await this.#load();
      await this.#persist({
        ...settings,
        skills: { ...settings.skills, [id]: { enabled } },
      });
    });
  }

  async setScanGlobal(scanGlobal: boolean): Promise<void> {
    return this.#withMutation(async () => {
      const settings = await this.#load();
      await this.#persist({ ...settings, scanGlobal });
    });
  }

  async setRoots(roots: readonly string[]): Promise<void> {
    const normalized = roots.map((root) => root.trim()).filter((root) => root.length > 0);
    return this.#withMutation(async () => {
      const settings = await this.#load();
      await this.#persist({ ...settings, roots: [...new Set(normalized)] });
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

  async #load(): Promise<SkillSettings> {
    let raw: string;
    try {
      raw = await this.#fs.readFile(this.#filePath, 'utf8');
    } catch {
      // Missing OR unreadable: a preferences file is never worth blocking a run.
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

  async #persist(settings: SkillSettings): Promise<void> {
    const directory = dirname(this.#filePath);
    await this.#fs.mkdir(directory, { recursive: true });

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
