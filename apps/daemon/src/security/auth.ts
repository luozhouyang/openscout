import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export const SESSION_COOKIE = 'openscout_session';
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const TOKEN_PATTERN = /^[0-9a-f]{64}$/u;
const ACCESS_FILE_VERSION = 1;

interface AccessRecord {
  version: 1;
  token: string;
}

export function accessFilePath(dataDir: string): string {
  return join(dataDir, 'daemon', 'access.json');
}

function isAccessRecord(value: unknown): value is AccessRecord {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    record['version'] === ACCESS_FILE_VERSION &&
    typeof record['token'] === 'string' &&
    TOKEN_PATTERN.test(record['token'])
  );
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function readCookie(cookieHeader: string | undefined, name: string): string | undefined {
  if (cookieHeader === undefined || cookieHeader.length === 0) return undefined;
  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export class AccessControl {
  readonly token: string;
  readonly #now: () => number;

  constructor(token: string, now: () => number = () => Date.now()) {
    if (!TOKEN_PATTERN.test(token)) {
      throw new Error('Invalid access token');
    }
    this.token = token;
    this.#now = now;
  }

  static async loadOrCreate(
    dataDir: string,
    now: () => number = () => Date.now(),
  ): Promise<AccessControl> {
    const filePath = accessFilePath(dataDir);
    try {
      const parsed: unknown = JSON.parse(await readFile(filePath, 'utf8'));
      if (isAccessRecord(parsed)) return new AccessControl(parsed.token, now);
    } catch {
      // Missing or corrupt file is regenerated below.
    }
    const token = randomBytes(32).toString('hex');
    await mkdir(dirname(filePath), { recursive: true });
    const temporary = `${filePath}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(temporary, JSON.stringify({ version: ACCESS_FILE_VERSION, token }), {
      mode: 0o600,
    });
    await chmod(temporary, 0o600);
    await rename(temporary, filePath);
    await chmod(filePath, 0o600);
    return new AccessControl(token, now);
  }

  verifyAccessToken(candidate: string | undefined): boolean {
    return candidate !== undefined && safeEqual(candidate, this.token);
  }

  createSessionValue(ttlMs: number = SESSION_TTL_MS): string {
    const expiresAt = this.#now() + ttlMs;
    const payload = `v1.${expiresAt}`;
    const signature = createHmac('sha256', this.token).update(payload).digest('base64url');
    return `${payload}.${signature}`;
  }

  createSessionCookie(ttlMs: number = SESSION_TTL_MS): string {
    const maxAgeSeconds = Math.max(1, Math.floor(ttlMs / 1000));
    return `${SESSION_COOKIE}=${encodeURIComponent(this.createSessionValue(ttlMs))}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
  }

  clearSessionCookie(): string {
    return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
  }

  verifySessionCookie(cookieHeader: string | undefined): boolean {
    const value = readCookie(cookieHeader, SESSION_COOKIE);
    if (value === undefined) return false;
    const parts = value.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1') return false;
    const expiresAt = Number(parts[1]);
    if (!Number.isFinite(expiresAt) || expiresAt <= this.#now()) return false;
    const payload = `${parts[0]}.${parts[1]}`;
    const expected = createHmac('sha256', this.token).update(payload).digest('base64url');
    return safeEqual(parts[2] ?? '', expected);
  }
}
