import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { AppError } from '@openscout/shared';

/**
 * Encrypted secret storage (architecture §17.4).
 *
 * The main process is the only place that holds API keys in clear text. This
 * store encrypts every value with Electron's `safeStorage` (injected, so the
 * module stays Electron-free and testable) and persists only base64 ciphertext
 * in `<userData>/secrets.json`.
 *
 * Guarantees:
 * - Plaintext is never written to disk, logged, or included in an error.
 * - When the OS keyring is unavailable the store refuses to write instead of
 *   silently falling back to plaintext.
 * - Writes use a same-directory temporary file plus `rename` (atomic on POSIX),
 *   and the resulting file is forced to `0600`.
 * - Mutations run through a private promise queue, so concurrent `set`/`delete`
 *   calls cannot read the same document and lose each other's entry. Reads are
 *   not queued: every write replaces the file atomically.
 * - A corrupt file or undecryptable value raises a sanitized `INTERNAL_ERROR`
 *   rather than being overwritten with an empty document.
 */

/** The subset of Electron `safeStorage` this store needs. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean;
  encryptString(value: string): Buffer;
  decryptString(buffer: Buffer): string;
}

/**
 * The subset of `node:fs/promises` this store uses. Injectable so tests can
 * simulate I/O failures without touching a real filesystem.
 */
export interface SecretStoreFileSystem {
  readFile(path: string, encoding: 'utf8'): Promise<string>;
  writeFile(path: string, data: string, options: { mode: number }): Promise<void>;
  rename(source: string, destination: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  mkdir(path: string, options: { recursive: true }): Promise<string | undefined>;
  unlink(path: string): Promise<void>;
}

export interface SecretStoreOptions {
  /** Usually `<userData>/secrets.json`. */
  filePath: string;
  safeStorage: SafeStorageLike;
  fs?: SecretStoreFileSystem | undefined;
}

/** On-disk document shape. Values are base64 of `safeStorage.encryptString`. */
interface SecretsDocument {
  version: 1;
  secrets: Record<string, string>;
}

/** Only the documented field set is trusted; anything else is corruption. */
const FILE_VERSION = 1;

const FILE_MODE = 0o600;

const nodeFileSystem: SecretStoreFileSystem = {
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

function emptyDocument(): SecretsDocument {
  return { version: FILE_VERSION, secrets: {} };
}

function encryptionUnavailable(): AppError {
  return new AppError('INTERNAL_ERROR', 'Secure storage is not available on this system');
}

function unreadable(): AppError {
  // Deliberately contains neither the key nor the ciphertext.
  return new AppError('INTERNAL_ERROR', 'Unable to read stored credentials');
}

function unwritable(): AppError {
  return new AppError('INTERNAL_ERROR', 'Unable to store credentials');
}

function isSecretsDocument(value: unknown): value is SecretsDocument {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as { version?: unknown; secrets?: unknown };
  if (candidate.version !== FILE_VERSION) {
    return false;
  }
  if (
    typeof candidate.secrets !== 'object' ||
    candidate.secrets === null ||
    Array.isArray(candidate.secrets)
  ) {
    return false;
  }
  return Object.values(candidate.secrets as Record<string, unknown>).every(
    (entry) => typeof entry === 'string',
  );
}

export class SecretStore {
  readonly #filePath: string;
  readonly #safeStorage: SafeStorageLike;
  readonly #fs: SecretStoreFileSystem;
  /** Tail of the mutation queue; always settles, so a failure cannot wedge it. */
  #mutationQueue: Promise<void> = Promise.resolve();

  constructor(options: SecretStoreOptions) {
    this.#filePath = options.filePath;
    this.#safeStorage = options.safeStorage;
    this.#fs = options.fs ?? nodeFileSystem;
  }

  /**
   * Encrypts and persists a secret. Rejects when the OS keyring is
   * unavailable; a plaintext fallback is never attempted.
   */
  async set(key: string, value: string): Promise<void> {
    return this.#withMutation(() => this.#set(key, value));
  }

  /**
   * Decrypts a stored secret. A missing key resolves to `undefined`; a
   * corrupt file or a value that cannot be decrypted raises a sanitized error.
   */
  async get(key: string): Promise<string | undefined> {
    const { secrets } = await this.#load();
    const encoded = secrets[key];
    if (encoded === undefined) {
      return undefined;
    }
    try {
      return this.#safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    } catch {
      throw unreadable();
    }
  }

  /** Removes a secret. Deleting an absent key is a no-op. */
  async delete(key: string): Promise<void> {
    return this.#withMutation(() => this.#delete(key));
  }

  /**
   * Presence check without decryption. Used to enrich provider metadata with
   * `hasApiKey`; a corrupt value still counts as present (reading it later
   * fails loudly instead of pretending the provider has no key).
   */
  async has(key: string): Promise<boolean> {
    const { secrets } = await this.#load();
    return secrets[key] !== undefined;
  }

  /** Raw file contents for tests; `''` when the file does not exist yet. */
  async readRaw(): Promise<string> {
    try {
      return await this.#fs.readFile(this.#filePath, 'utf8');
    } catch (error) {
      if (isEnoent(error)) {
        return '';
      }
      throw unreadable();
    }
  }

  async #set(key: string, value: string): Promise<void> {
    if (key.trim().length === 0) {
      throw new AppError('INVALID_INPUT', 'Secret key is required');
    }
    if (value.length === 0) {
      throw new AppError('INVALID_INPUT', 'Secret value is required');
    }
    if (!this.#safeStorage.isEncryptionAvailable()) {
      throw encryptionUnavailable();
    }

    let ciphertext: Buffer;
    try {
      ciphertext = this.#safeStorage.encryptString(value);
    } catch {
      throw unwritable();
    }

    // Load first: a corrupt file must not be replaced with a one-key document.
    const document = await this.#load();
    const secrets: Record<string, string> = {
      ...document.secrets,
      [key]: ciphertext.toString('base64'),
    };
    await this.#persist({ version: FILE_VERSION, secrets });
  }

  async #delete(key: string): Promise<void> {
    const document = await this.#load();
    if (document.secrets[key] === undefined) {
      return;
    }
    const secrets: Record<string, string> = {};
    for (const [storedKey, ciphertext] of Object.entries(document.secrets)) {
      if (storedKey !== key) {
        secrets[storedKey] = ciphertext;
      }
    }
    await this.#persist({ version: FILE_VERSION, secrets });
  }

  /**
   * Serializes a read-modify-write mutation. Without this, two concurrent
   * `set`/`delete` calls could load the same document and the last atomic
   * rename would silently drop the other entry.
   */
  async #withMutation<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#mutationQueue.then(operation);
    this.#mutationQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  async #load(): Promise<SecretsDocument> {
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
    if (!isSecretsDocument(parsed)) {
      throw unreadable();
    }
    return parsed;
  }

  async #persist(document: SecretsDocument): Promise<void> {
    const directory = dirname(this.#filePath);
    try {
      await this.#fs.mkdir(directory, { recursive: true });
    } catch {
      throw unwritable();
    }

    const temporaryPath = `${this.#filePath}.${randomUUID()}.tmp`;
    try {
      await this.#fs.writeFile(temporaryPath, JSON.stringify(document), {
        mode: FILE_MODE,
      });
      // `mode` is subject to umask; chmod makes 0600 deterministic.
      await this.#fs.chmod(temporaryPath, FILE_MODE);
      await this.#fs.rename(temporaryPath, this.#filePath);
      await this.#fs.chmod(this.#filePath, FILE_MODE);
    } catch {
      await this.#fs.unlink(temporaryPath).catch(() => undefined);
      throw unwritable();
    }
  }
}
