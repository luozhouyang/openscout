import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import {
  AiProviderSchema,
  AiProviderUpsertSchema,
  type AiProvider,
  type AiProviderUpsert,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/**
 * Persisted AI provider metadata (architecture §17.4).
 *
 * Only non-secret fields live here. API keys are encrypted by `SecretStore`
 * and are never accepted from this store's input or written to its file.
 *
 * `AiProvider.hasApiKey` is a derived field owned by the IPC/secret layer:
 * `list()`, `get()`, and `save()` always report `false` (the file value is
 * stripped on load and never persisted), and callers enrich it with
 * `toProviderSettingsPort` or the IPC handler.
 *
 * The file is `<userData>/ai-providers.json` and is written atomically with
 * mode `0600`. A missing file reads as an empty list; a malformed file raises
 * a sanitized error so a parse bug cannot silently erase user settings.
 * Mutations are serialized through a promise queue so concurrent `save` calls
 * cannot lose each other's provider.
 */

/** The subset of `node:fs/promises` this store uses (injectable for tests). */
export interface AiProviderSettingsFileSystem {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
}

export interface AiProviderSettingsStoreOptions {
  /** Usually `<userData>/ai-providers.json`. */
  filePath: string;
  /**
   * Accepted for symmetry with other settings stores. Provider records have no
   * timestamp in the IPC contract, so this value is never persisted.
   */
  now?: (() => Date) | undefined;
  /** Defaults to `crypto.randomUUID`. */
  createId?: (() => string) | undefined;
  fs?: AiProviderSettingsFileSystem | undefined;
}

/** On-disk document shape; `hasApiKey` is derived, never persisted. */
type PersistedProvider = Omit<AiProvider, 'hasApiKey'>;

interface PersistedProviderDocument {
  version: 1;
  providers: PersistedProvider[];
}

/** In-memory shape; every provider carries the normalized `hasApiKey: false`. */
interface ProviderDocument {
  version: 1;
  providers: AiProvider[];
}

const FILE_VERSION = 1;

const FILE_MODE = 0o600;

const nodeFileSystem: AiProviderSettingsFileSystem = {
  readFile: (path, encoding) => readFile(path, encoding),
  writeFile: (path, data, options) => writeFile(path, data, options),
  rename: (source, destination) => rename(source, destination),
  chmod: (path, mode) => chmod(path, mode),
  mkdir: async (path, options) => mkdir(path, options),
  unlink: (path) => unlink(path),
};

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  );
}

function unreadable(): AppError {
  return new AppError('INTERNAL_ERROR', 'Unable to read AI provider settings');
}

function unwritable(): AppError {
  return new AppError('INTERNAL_ERROR', 'Unable to store AI provider settings');
}

function invalidInput(): AppError {
  // Never embed the Zod issue list: the raw input may contain an API key.
  return new AppError('INVALID_INPUT', 'Invalid AI provider settings');
}

function emptyDocument(): ProviderDocument {
  return { version: FILE_VERSION, providers: [] };
}

function cloneProvider(provider: AiProvider): AiProvider {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    ...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
    model: provider.model,
    enabled: provider.enabled,
    // Derived from SecretStore by the caller; never trusted from file or input.
    hasApiKey: false,
  };
}

function toPersistedProvider(provider: AiProvider): PersistedProvider {
  return {
    id: provider.id,
    name: provider.name,
    kind: provider.kind,
    ...(provider.baseUrl === undefined ? {} : { baseUrl: provider.baseUrl }),
    model: provider.model,
    enabled: provider.enabled,
  };
}

function parseUpsert(input: AiProviderUpsert) {
  let baseUrl: string | undefined;
  if (typeof input.baseUrl === 'string') {
    const trimmed = input.baseUrl.trim();
    baseUrl = trimmed.length === 0 ? undefined : trimmed;
  }
  const candidate: unknown = {
    ...(input.id === undefined ? {} : { id: input.id }),
    name: input.name.trim(),
    kind: input.kind,
    ...(baseUrl === undefined ? {} : { baseUrl }),
    model: input.model.trim(),
    ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
  };
  return AiProviderUpsertSchema.safeParse(candidate);
}

function isProviderDocument(value: unknown): value is PersistedProviderDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as { version?: unknown; providers?: unknown };
  return candidate.version === FILE_VERSION && Array.isArray(candidate.providers);
}

export class AiProviderSettingsStore {
  readonly #filePath: string;
  readonly #createId: () => string;
  readonly #fs: AiProviderSettingsFileSystem;
  /** Tail of the mutation queue; always settles, so a failure cannot wedge it. */
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: AiProviderSettingsStoreOptions) {
    this.#filePath = options.filePath;
    this.#createId = options.createId ?? (() => randomUUID());
    this.#fs = options.fs ?? nodeFileSystem;
  }

  /** Returns every configured provider, in file order. */
  async list(): Promise<AiProvider[]> {
    const document = await this.#load();
    return document.providers.map(cloneProvider);
  }

  /** Returns one provider or `undefined`; never exposes a stored secret. */
  async get(id: string): Promise<AiProvider | undefined> {
    const document = await this.#load();
    const provider = document.providers.find((entry) => entry.id === id);
    return provider === undefined ? undefined : cloneProvider(provider);
  }

  /**
   * Inserts or updates provider metadata. A missing `id` is generated; the
   * `apiKey` field is ignored entirely. `hasApiKey` is never persisted and is
   * always returned as `false` for the caller to enrich.
   *
   * An omitted (or blank) `baseUrl` and an omitted `enabled` preserve the
   * existing value on update; new rows default `enabled: true`. `baseUrl`
   * therefore cannot be cleared through this method.
   */
  async save(input: AiProviderUpsert): Promise<AiProvider> {
    const parsed = parseUpsert(input);
    if (!parsed.success) {
      throw invalidInput();
    }
    return this.#withMutation(() => this.#save(parsed.data));
  }

  /**
   * Deletes provider metadata by id. Returns `false` when no such provider
   * exists, so the caller can delete the secret idempotently. The encrypted
   * secret is owned by `SecretStore`; this store never touches it.
   */
  async delete(id: string): Promise<boolean> {
    return this.#withMutation(() => this.#delete(id));
  }

  async #delete(id: string): Promise<boolean> {
    const document = await this.#load();
    const providers = document.providers.filter((entry) => entry.id !== id);
    if (providers.length === document.providers.length) {
      return false;
    }
    await this.#persist({ version: FILE_VERSION, providers });
    return true;
  }

  async #save(input: AiProviderUpsert): Promise<AiProvider> {
    const document = await this.#load();
    const id = input.id ?? this.#createId();
    if (id.trim().length === 0) {
      throw invalidInput();
    }

    const existingIndex = document.providers.findIndex((entry) => entry.id === id);
    const existing = existingIndex === -1 ? undefined : document.providers[existingIndex];
    const baseUrl = input.baseUrl ?? existing?.baseUrl;
    const provider: AiProvider = {
      id,
      name: input.name,
      kind: input.kind,
      ...(baseUrl === undefined ? {} : { baseUrl }),
      model: input.model,
      // Preserve an existing toggle when an update omits it; new rows default on.
      enabled: input.enabled ?? existing?.enabled ?? true,
      // Derived from SecretStore by the caller; never persisted here.
      hasApiKey: false,
    };

    const providers = [...document.providers];
    if (existingIndex === -1) {
      providers.push(provider);
    } else {
      providers[existingIndex] = provider;
    }

    await this.#persist({ version: FILE_VERSION, providers });
    return cloneProvider(provider);
  }

  /**
   * Serializes a read-modify-write mutation. Without this, two concurrent
   * `save` calls could load the same document and the last atomic rename would
   * silently drop the other provider.
   */
  async #withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #load(): Promise<ProviderDocument> {
    let raw: string;
    try {
      raw = await this.#fs.readFile(this.#filePath, 'utf8');
    } catch (error) {
      if (isEnoent(error)) {
        return emptyDocument();
      }
      throw unreadable();
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw unreadable();
    }
    if (!isProviderDocument(parsed)) {
      throw unreadable();
    }

    const providers: AiProvider[] = [];
    for (const entry of parsed.providers) {
      // `hasApiKey` is not part of the persisted contract: ignore whatever an
      // older file contains (or a hand-edited value) and normalize it to false.
      const result = AiProviderSchema.safeParse({
        ...(typeof entry === 'object' && entry !== null ? entry : {}),
        hasApiKey: false,
      });
      if (!result.success) {
        throw unreadable();
      }
      providers.push({ ...result.data, hasApiKey: false });
    }
    return { version: FILE_VERSION, providers };
  }

  async #persist(document: ProviderDocument): Promise<void> {
    const persisted: PersistedProviderDocument = {
      version: FILE_VERSION,
      providers: document.providers.map(toPersistedProvider),
    };
    const directory = dirname(this.#filePath);
    try {
      await this.#fs.mkdir(directory, { recursive: true });
    } catch {
      throw unwritable();
    }

    const temporaryPath = `${this.#filePath}.${randomUUID()}.tmp`;
    try {
      await this.#fs.writeFile(temporaryPath, JSON.stringify(persisted), {
        mode: FILE_MODE,
      });
      await this.#fs.chmod(temporaryPath, FILE_MODE);
      await this.#fs.rename(temporaryPath, this.#filePath);
      await this.#fs.chmod(this.#filePath, FILE_MODE);
    } catch {
      await this.#fs.unlink(temporaryPath).catch(() => undefined);
      throw unwritable();
    }
  }
}

/** Just the presence check the adapter needs from `SecretStore`. */
export interface ProviderSecretPresencePort {
  has(key: string): Promise<boolean> | boolean;
}

/** The read shape `AiProviderService` consumes (see `AiProviderSettingsPort`). */
export interface ProviderSettingsPort {
  listProviders(): Promise<AiProvider[]>;
  getProvider(id: string): Promise<AiProvider | undefined>;
}

/**
 * Adapter between this store and `AiProviderService` (Task 7).
 *
 * The service asks for `listProviders()`/`getProvider()` and reads
 * `hasApiKey` to decide whether a key is expected, while this store exposes
 * `list()`/`get()` and always reports `hasApiKey: false`. Pass this adapter
 * as the service's `settings` port; it is intentionally not wired here:
 *
 *   const service = new AiProviderService({
 *     settings: toProviderSettingsPort(settingsStore, secretStore),
 *     secretStore,
 *   });
 */
export function toProviderSettingsPort(
  store: AiProviderSettingsStore,
  secretStore: ProviderSecretPresencePort,
): ProviderSettingsPort {
  return {
    listProviders: async () =>
      Promise.all(
        (await store.list()).map(async (provider) => ({
          ...provider,
          hasApiKey: await secretStore.has(provider.id),
        })),
      ),
    getProvider: async (id: string) => {
      const provider = await store.get(id);
      return provider === undefined
        ? undefined
        : { ...provider, hasApiKey: await secretStore.has(provider.id) };
    },
  };
}
