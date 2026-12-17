import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { SafeStorageLike } from './secret-store.ts';

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export function secretKeyFilePath(dataDir: string): string {
  return join(dataDir, 'daemon', 'secrets.key');
}

/**
 * Daemon-side credential encryption with a random master key kept in a
 * 0600 file per data directory.
 */
export class FileKeySafeStorage implements SafeStorageLike {
  readonly #key: Buffer;

  constructor(key: Buffer) {
    if (key.length !== KEY_BYTES) throw new Error('Invalid encryption key');
    this.#key = Buffer.from(key);
  }

  static async loadOrCreate(dataDir: string): Promise<FileKeySafeStorage> {
    const filePath = secretKeyFilePath(dataDir);
    try {
      const decoded = Buffer.from((await readFile(filePath, 'utf8')).trim(), 'base64');
      if (decoded.length === KEY_BYTES) return new FileKeySafeStorage(decoded);
    } catch {
      // Missing or corrupt key file is regenerated below.
    }
    const key = randomBytes(KEY_BYTES);
    await mkdir(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporary, key.toString('base64'), { mode: 0o600 });
    await chmod(temporary, 0o600);
    await rename(temporary, filePath);
    await chmod(filePath, 0o600);
    return new FileKeySafeStorage(key);
  }

  isEncryptionAvailable(): boolean {
    return true;
  }

  encryptString(value: string): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv);
    const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, encrypted]);
  }

  decryptString(buffer: Buffer): string {
    if (buffer.length < IV_BYTES + TAG_BYTES) {
      throw new Error('Unable to decrypt stored credential');
    }
    const iv = buffer.subarray(0, IV_BYTES);
    const tag = buffer.subarray(IV_BYTES, IV_BYTES + TAG_BYTES);
    const encrypted = buffer.subarray(IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', this.#key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }
}
