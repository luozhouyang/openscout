import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import type { Toolset, ToolsetSetting } from '@product-scout/contracts';

/**
 * Persisted research-agent tool budget (§5.4).
 *
 * The desktop defaults to the 15-tool core surface; the settings toggle can
 * switch to the full 37-tool surface. The file is `<userData>/toolset.json`:
 *
 * ```json
 * { "toolset": "core" }
 * ```
 *
 * A missing or corrupt file reads as the core default: a tool-surface
 * preference is never worth blocking a research run over. Writes are atomic
 * and serialized so two toggles cannot race into a half-written file.
 */

/** The subset of `node:fs/promises` this store uses (injectable for tests). */
export interface ToolsetSettingsFileSystem {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
}

export interface ToolsetSettingsStoreOptions {
  /** Usually `<userData>/toolset.json`. */
  filePath: string;
  fs?: ToolsetSettingsFileSystem | undefined;
}

const DEFAULT_TOOLSET: Toolset = 'core';

const FILE_MODE = 0o600;

const nodeFileSystem: ToolsetSettingsFileSystem = {
  readFile: (path, encoding) => readFile(path, encoding),
  writeFile: (path, data, options) => writeFile(path, data, options),
  rename: (source, destination) => rename(source, destination),
  chmod: (path, mode) => chmod(path, mode),
  mkdir: async (path, options) => mkdir(path, options),
  unlink: (path) => unlink(path),
};

function defaultSetting(): ToolsetSetting {
  return { toolset: DEFAULT_TOOLSET };
}

function isToolset(value: unknown): value is Toolset {
  return value === 'core' || value === 'full';
}

/** Accepts only the documented shape; anything else falls back to defaults. */
function parseSetting(value: unknown): ToolsetSetting | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  const toolset = (value as Record<string, unknown>)['toolset'];
  return isToolset(toolset) ? { toolset } : undefined;
}

export class ToolsetSettingsStore {
  readonly #filePath: string;
  readonly #fs: ToolsetSettingsFileSystem;
  /** Tail of the mutation queue; always settles, so a failure cannot wedge it. */
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: ToolsetSettingsStoreOptions) {
    this.#filePath = options.filePath;
    this.#fs = options.fs ?? nodeFileSystem;
  }

  async get(): Promise<ToolsetSetting> {
    let raw: string;
    try {
      raw = await this.#fs.readFile(this.#filePath, 'utf8');
    } catch {
      return defaultSetting();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return defaultSetting();
    }
    return parseSetting(parsed) ?? defaultSetting();
  }

  async update(input: ToolsetSetting): Promise<ToolsetSetting> {
    const setting: ToolsetSetting = { toolset: input.toolset };
    return this.#withMutation(async () => {
      await this.#persist(setting);
      return { ...setting };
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

  async #persist(setting: ToolsetSetting): Promise<void> {
    await this.#fs.mkdir(dirname(this.#filePath), { recursive: true });

    const temporaryPath = `${this.#filePath}.${randomUUID()}.tmp`;
    try {
      await this.#fs.writeFile(temporaryPath, JSON.stringify(setting), { mode: FILE_MODE });
      await this.#fs.chmod(temporaryPath, FILE_MODE);
      await this.#fs.rename(temporaryPath, this.#filePath);
      await this.#fs.chmod(this.#filePath, FILE_MODE);
    } catch (error) {
      await this.#fs.unlink(temporaryPath).catch(() => undefined);
      throw error;
    }
  }
}
