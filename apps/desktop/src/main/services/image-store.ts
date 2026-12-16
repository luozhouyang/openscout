import { createHash } from 'node:crypto';
import { mkdir, readdir, stat, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

import type { StoredImage } from '@openscout/contracts';
import { storedImages, type DatabaseHandle } from '@openscout/database';
import { newId } from '@openscout/shared';
import { eq } from 'drizzle-orm';

/**
 * Image store (Spec §16.2).
 *
 * Bytes live on disk under `<appPaths.files>/product-images`; SQLite keeps only
 * metadata. Downloads are https-only, capped at 10 MB, and de-duplicated by
 * SHA-256 so multiple listings referencing the same image share one file.
 */

const TEN_MEGABYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 3;

const MIME_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

export type ImageStoreErrorCode =
  | 'invalid_url'
  | 'insecure_url'
  | 'insecure_redirect'
  | 'too_many_redirects'
  | 'download_failed'
  | 'invalid_content_type'
  | 'too_large'
  | 'write_failed';

export class ImageStoreError extends Error {
  constructor(
    readonly code: ImageStoreErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'ImageStoreError';
  }
}

export interface ImageResponse {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  arrayBuffer?(): Promise<ArrayBuffer>;
}

export type ImageFetch = (url: string) => Promise<ImageResponse>;

export interface ImageStoreOptions {
  db: DatabaseHandle;
  /** Electron `appPaths.files`; images are written to `<files>/product-images`. */
  appPaths: { files: string };
  fetchImpl?: ImageFetch;
  maxBytes?: number;
  now?: () => string;
}

export interface CleanupResult {
  removed: number;
  orphanRemoved: number;
  freedBytes: number;
  remainingBytes: number;
}

type ImageRow = typeof storedImages.$inferSelect;

function toStoredImage(row: ImageRow): StoredImage {
  return {
    id: row.id,
    sourceUrl: row.sourceUrl,
    ...(row.localPath === null ? {} : { localPath: row.localPath }),
    ...(row.contentHash === null ? {} : { contentHash: row.contentHash }),
    ...(row.width === null ? {} : { width: row.width }),
    ...(row.height === null ? {} : { height: row.height }),
    ...(row.mimeType === null ? {} : { mimeType: row.mimeType }),
    ...(row.downloadedAt === null ? {} : { downloadedAt: row.downloadedAt }),
  };
}

function extensionFor(mimeType: string): string | undefined {
  return MIME_EXTENSIONS[mimeType];
}

function isInside(base: string, candidate: string): boolean {
  const normalizedBase = base.endsWith(sep) ? base : `${base}${sep}`;
  return candidate === base || candidate.startsWith(normalizedBase);
}

export class ImageStore {
  private readonly db: DatabaseHandle['db'];
  private readonly fetchImpl: ImageFetch;
  private readonly maxBytes: number;
  private readonly now: () => string;
  private readonly imagesDir: string;
  private readonly warnings: string[] = [];

  constructor(options: ImageStoreOptions) {
    this.db = options.db.db;
    this.maxBytes = options.maxBytes ?? TEN_MEGABYTES;
    this.now = options.now ?? (() => new Date().toISOString());
    this.imagesDir = resolve(options.appPaths.files, 'product-images');
    this.fetchImpl =
      options.fetchImpl ??
      ((url) => {
        const signal = AbortSignal.timeout(30_000);
        return fetch(url, { redirect: 'manual', signal }) as unknown as Promise<ImageResponse>;
      });
  }

  /** Non-fatal issues (oversized images, skipped rows) since the last drain. */
  getWarnings(): string[] {
    return [...this.warnings];
  }

  takeWarnings(): string[] {
    const drained = [...this.warnings];
    this.warnings.length = 0;
    return drained;
  }

  /**
   * Follows redirects manually so an https URL can never be downgraded to
   * http. Each hop is re-validated and the chain is capped.
   */
  private async download(sourceUrl: string): Promise<ImageResponse> {
    let current = sourceUrl;

    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await this.fetchImpl(current);

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (location === null || location.length === 0) {
          throw new ImageStoreError('download_failed', `redirect without location: ${current}`);
        }

        let next: URL;
        try {
          next = new URL(location, current);
        } catch {
          throw new ImageStoreError('download_failed', `invalid redirect location: ${location}`);
        }

        if (next.protocol !== 'https:') {
          this.warnings.push(`image redirect rejected: non-https location (${next.toString()})`);
          throw new ImageStoreError(
            'insecure_redirect',
            `image redirect must use https: ${next.toString()}`,
          );
        }

        current = next.toString();
        continue;
      }

      return response;
    }

    throw new ImageStoreError(
      'too_many_redirects',
      `too many redirects (max ${MAX_REDIRECTS}): ${sourceUrl}`,
    );
  }

  /** Reads a response body with a hard byte cap, without buffering past it. */
  private async readBody(response: ImageResponse, sourceUrl: string): Promise<Buffer> {
    if (response.body !== null && response.body !== undefined) {
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) {
            break;
          }
          if (value === undefined) {
            continue;
          }

          total += value.byteLength;
          if (total > this.maxBytes) {
            this.warnings.push(`image skipped: exceeds ${this.maxBytes} bytes (${sourceUrl})`);
            await reader.cancel().catch(() => undefined);
            throw new ImageStoreError('too_large', `image exceeds size limit: ${sourceUrl}`);
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }

      return Buffer.concat(chunks, total);
    }

    if (response.arrayBuffer === undefined) {
      throw new ImageStoreError('download_failed', `image response has no body: ${sourceUrl}`);
    }

    // Last resort for custom fetch implementations that cannot stream.
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.byteLength > this.maxBytes) {
      this.warnings.push(`image skipped: exceeds ${this.maxBytes} bytes (${sourceUrl})`);
      throw new ImageStoreError('too_large', `image exceeds size limit: ${sourceUrl}`);
    }
    return buffer;
  }

  async store(rawUrl: string): Promise<StoredImage> {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw new ImageStoreError('invalid_url', `invalid image URL: ${rawUrl}`);
    }

    if (parsed.protocol !== 'https:') {
      throw new ImageStoreError('insecure_url', `image URL must use https: ${rawUrl}`);
    }

    const sourceUrl = parsed.toString();
    const now = this.now();

    const existing = this.db
      .select()
      .from(storedImages)
      .where(eq(storedImages.sourceUrl, sourceUrl))
      .get();

    if (existing !== undefined && existing.localPath !== null) {
      // Treat a repeat download as an access so cleanup keeps hot images.
      this.db
        .update(storedImages)
        .set({ downloadedAt: now })
        .where(eq(storedImages.id, existing.id))
        .run();
      return toStoredImage({ ...existing, downloadedAt: now });
    }

    const response = await this.download(sourceUrl);
    if (!response.ok) {
      throw new ImageStoreError(
        'download_failed',
        `image download failed with status ${response.status}: ${sourceUrl}`,
      );
    }

    const contentLength = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(contentLength) && contentLength > this.maxBytes) {
      this.warnings.push(`image skipped: exceeds ${this.maxBytes} bytes (${sourceUrl})`);
      throw new ImageStoreError('too_large', `image exceeds size limit: ${sourceUrl}`);
    }

    const mimeType = (response.headers.get('content-type') ?? '')
      .split(';')[0]
      ?.trim()
      .toLowerCase();
    const extension = mimeType === undefined ? undefined : extensionFor(mimeType);
    if (extension === undefined) {
      this.warnings.push(
        `image skipped: unsupported content type "${mimeType ?? ''}" (${sourceUrl})`,
      );
      throw new ImageStoreError(
        'invalid_content_type',
        `unsupported image content type: ${mimeType ?? 'unknown'}`,
      );
    }

    const bytes = await this.readBody(response, sourceUrl);
    if (bytes.byteLength === 0) {
      throw new ImageStoreError('download_failed', `empty image response: ${sourceUrl}`);
    }

    const contentHash = createHash('sha256').update(bytes).digest('hex');

    const duplicate = this.db
      .select()
      .from(storedImages)
      .where(eq(storedImages.contentHash, contentHash))
      .get();

    let localPath: string;
    if (duplicate?.localPath != null) {
      localPath = duplicate.localPath;
    } else {
      localPath = join(this.imagesDir, `${contentHash}.${extension}`);
      try {
        await mkdir(this.imagesDir, { recursive: true });
        await writeFile(localPath, bytes, { flag: 'wx' }).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
            throw error;
          }
        });
      } catch (error) {
        throw new ImageStoreError(
          'write_failed',
          `failed to write image ${contentHash}.${extension}: ${(error as Error).message}`,
        );
      }
    }

    try {
      const row = this.db
        .insert(storedImages)
        .values({
          id: newId(),
          sourceUrl,
          localPath,
          contentHash,
          mimeType,
          downloadedAt: now,
          createdAt: now,
        })
        .returning()
        .get();
      return toStoredImage(row);
    } catch (error) {
      // Lost a race on the unique source_url index; return the winner.
      const winner = this.db
        .select()
        .from(storedImages)
        .where(eq(storedImages.sourceUrl, sourceUrl))
        .get();
      if (winner !== undefined) {
        return toStoredImage(winner);
      }
      throw error;
    }
  }

  /**
   * Deletes least-recently-downloaded images until the managed directory is at
   * or below `maxBytes`. Files referenced by multiple source URLs are only
   * removed when the last metadata row goes away.
   */
  async cleanup(maxBytes: number): Promise<CleanupResult> {
    const rows = this.db
      .select()
      .from(storedImages)
      .all()
      .sort((a, b) => {
        const left = a.downloadedAt ?? a.createdAt;
        const right = b.downloadedAt ?? b.createdAt;
        return left.localeCompare(right);
      });

    const sizes = new Map<string, number>();
    const refCounts = new Map<string, number>();
    for (const row of rows) {
      if (row.localPath === null) {
        continue;
      }
      if (!sizes.has(row.localPath)) {
        const fileStat = await stat(row.localPath).catch(() => undefined);
        sizes.set(row.localPath, fileStat?.size ?? 0);
      }
      refCounts.set(row.localPath, (refCounts.get(row.localPath) ?? 0) + 1);
    }

    let totalBytes = 0;
    for (const size of sizes.values()) {
      totalBytes += size;
    }

    let removed = 0;
    let freedBytes = 0;

    for (const row of rows) {
      if (totalBytes <= maxBytes) {
        break;
      }

      this.db.delete(storedImages).where(eq(storedImages.id, row.id)).run();
      removed += 1;

      if (row.localPath === null) {
        continue;
      }

      const remaining = (refCounts.get(row.localPath) ?? 1) - 1;
      refCounts.set(row.localPath, remaining);
      if (remaining > 0) {
        continue;
      }

      const size = sizes.get(row.localPath) ?? 0;
      const resolved = resolve(row.localPath);
      if (isInside(this.imagesDir, resolved)) {
        await unlink(resolved).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw error;
          }
        });
      }
      totalBytes -= size;
      freedBytes += size;
    }

    // Reclaim orphan files left by failed writes or a restored database.
    const referenced = new Set(
      this.db
        .select()
        .from(storedImages)
        .all()
        .map((row) => row.localPath)
        .filter((path): path is string => path !== null),
    );
    const entries = await readdir(this.imagesDir, { withFileTypes: true }).catch(() => []);
    let orphanRemoved = 0;

    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const path = resolve(join(this.imagesDir, entry.name));
      if (referenced.has(path) || !isInside(this.imagesDir, path)) {
        continue;
      }
      const fileStat = await stat(path).catch(() => undefined);
      await unlink(path).catch(() => undefined);
      orphanRemoved += 1;
      freedBytes += fileStat?.size ?? 0;
    }

    return {
      removed,
      orphanRemoved,
      freedBytes,
      remainingBytes: Math.max(0, totalBytes),
    };
  }
}
