import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDatabase, storedImages, type DatabaseHandle } from '@openscout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ImageStore,
  ImageStoreError,
  type ImageFetch,
  type ImageResponse,
} from '../../src/services/image-store.ts';

const pngA = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(64, 0x01)]);
const pngB = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(64, 0x02)]);

let directory: string;
let handle: DatabaseHandle;
let server: Server;
let baseUrl: string;
let clock: number;
const hits = new Map<string, number>();

function fetchFromFixture(): ImageFetch {
  return async (url: string): Promise<ImageResponse> => {
    const pathname = new URL(url).pathname;
    hits.set(pathname, (hits.get(pathname) ?? 0) + 1);
    const response = await fetch(`${baseUrl}${pathname}`);
    return response as unknown as ImageResponse;
  };
}

function store(maxBytes?: number): ImageStore {
  return new ImageStore({
    db: handle,
    appPaths: { files: directory },
    fetchImpl: fetchFromFixture(),
    ...(maxBytes === undefined ? {} : { maxBytes }),
    now: () => new Date(clock).toISOString(),
  });
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'image-store-'));
  handle = createDatabase({ path: join(directory, 'test.sqlite'), runMigrations: true });
  clock = Date.parse('2026-12-07T00:00:00.000Z');
  hits.clear();

  server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://localhost').pathname;

    if (pathname === '/a.png') {
      response.writeHead(200, { 'content-type': 'image/png', 'content-length': pngA.length });
      response.end(pngA);
      return;
    }
    if (pathname === '/b.png') {
      response.writeHead(200, { 'content-type': 'image/png', 'content-length': pngB.length });
      response.end(pngB);
      return;
    }
    if (pathname === '/copy-of-a.png') {
      response.writeHead(200, { 'content-type': 'image/png', 'content-length': pngA.length });
      response.end(pngA);
      return;
    }
    if (pathname === '/page.html') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<html></html>');
      return;
    }
    response.writeHead(404).end();
  });

  await new Promise<void>((resolvePromise) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      baseUrl = `http://127.0.0.1:${port}`;
      resolvePromise();
    });
  });
});

afterEach(async () => {
  handle.close();
  await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
  await rm(directory, { recursive: true, force: true });
});

describe('ImageStore', () => {
  it('rejects non-https urls before downloading', async () => {
    const images = store();

    await expect(images.store('http://example.com/a.png')).rejects.toMatchObject({
      code: 'insecure_url',
    } satisfies Partial<ImageStoreError>);
    expect(hits.size).toBe(0);
  });

  it('stores bytes on disk and metadata in sqlite', async () => {
    const images = store();
    const stored = await images.store('https://images.example/a.png');

    expect(stored.contentHash).toHaveLength(64);
    expect(stored.mimeType).toBe('image/png');
    expect(stored.localPath).toContain('product-images');
    expect((await stat(stored.localPath ?? '')).size).toBe(pngA.length);
    expect(handle.db.select().from(storedImages).all()).toHaveLength(1);

    const again = await images.store('https://images.example/a.png');
    expect(again.id).toBe(stored.id);
    expect(hits.get('/a.png')).toBe(1);
  });

  it('de-duplicates files by sha-256 across source urls', async () => {
    const images = store();
    const first = await images.store('https://images.example/a.png');
    clock += 1000;
    const second = await images.store('https://images.example/copy-of-a.png');

    expect(second.localPath).toBe(first.localPath);
    expect(second.contentHash).toBe(first.contentHash);
    expect(handle.db.select().from(storedImages).all()).toHaveLength(2);
    expect(await readdir(join(directory, 'product-images'))).toHaveLength(1);
  });

  it('skips oversized and non-image responses with warnings', async () => {
    const images = store(32);

    await expect(images.store('https://images.example/a.png')).rejects.toMatchObject({
      code: 'too_large',
    });
    await expect(images.store('https://images.example/page.html')).rejects.toMatchObject({
      code: 'invalid_content_type',
    });

    expect(images.getWarnings()).toHaveLength(2);
    expect(await readdir(join(directory, 'product-images')).catch(() => [])).toHaveLength(0);
  });

  it('cleans up least recently used images until below the limit', async () => {
    const images = store();
    const first = await images.store('https://images.example/a.png');
    clock += 60_000;
    const second = await images.store('https://images.example/b.png');

    const firstSize = (await stat(first.localPath ?? '')).size;
    const secondSize = (await stat(second.localPath ?? '')).size;

    const result = await images.cleanup(firstSize + secondSize - 1);

    expect(result.removed).toBe(1);
    expect(result.freedBytes).toBe(firstSize);
    expect(await stat(first.localPath ?? '').catch(() => undefined)).toBeUndefined();
    expect((await stat(second.localPath ?? '')).size).toBe(secondSize);
    expect(handle.db.select().from(storedImages).all()).toHaveLength(1);
  });

  it('reclaims orphan files that have no metadata row', async () => {
    const images = store();
    await images.store('https://images.example/a.png');
    const orphan = join(directory, 'product-images', 'orphan.png');
    await writeFile(orphan, Buffer.alloc(17));

    const result = await images.cleanup(Number.MAX_SAFE_INTEGER);

    expect(result.orphanRemoved).toBe(1);
    expect(await stat(orphan).catch(() => undefined)).toBeUndefined();
  });

  it('rejects https-to-http redirects before following them', async () => {
    const visits: string[] = [];
    const images = new ImageStore({
      db: handle,
      appPaths: { files: directory },
      fetchImpl: async (url) => {
        visits.push(url);
        return new Response(null, {
          status: 302,
          headers: { location: 'http://cdn.example/a.png' },
        }) as unknown as ImageResponse;
      },
    });

    await expect(images.store('https://images.example/a.png')).rejects.toMatchObject({
      code: 'insecure_redirect',
    });
    expect(visits).toEqual(['https://images.example/a.png']);
  });

  it('stops reading a streaming body once the limit is crossed', async () => {
    let pulled = 0;
    const images = new ImageStore({
      db: handle,
      appPaths: { files: directory },
      maxBytes: 64,
      fetchImpl: async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulled += 32;
            if (pulled > 32 * 100) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(32));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }) as unknown as ImageResponse;
      },
    });

    await expect(images.store('https://images.example/stream.png')).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(pulled).toBeLessThan(32 * 10);
    expect(images.getWarnings().join(' ')).toContain('exceeds 64 bytes');
  });
});
