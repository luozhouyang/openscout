import { mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IpcMap, type SocialImportInput } from '@product-scout/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  createSocialIpcHandlers,
  SOCIAL_IMPORT_MAX_BYTES,
  SOCIAL_POSTS_PAGE_SIZE,
  SOCIAL_POSTS_PAGE_SIZE_MAX,
  type SocialIngestOutcome,
  type SocialPostRow,
  type SocialPostReadPort,
} from './social.ts';
import { createIpcRouter, type IpcInvokeEvent } from '../router.ts';

const FILE_EVENT: IpcInvokeEvent = {
  senderFrame: { url: 'file:///app/out/renderer/index.html' },
};

function ingestOutcome(overrides: Partial<SocialIngestOutcome> = {}): SocialIngestOutcome {
  return {
    runId: 'run-1',
    status: 'completed',
    recordCount: 2,
    importedCount: 1,
    updatedCount: 1,
    skippedCount: 0,
    errorCount: 0,
    warnings: [],
    errors: [],
    postIds: ['post-1', 'post-2'],
    ...overrides,
  };
}

function postRow(overrides: Partial<SocialPostRow> = {}): SocialPostRow {
  return {
    id: 'post-1',
    platform: 'tiktok',
    externalId: 'tt-1',
    kind: 'video',
    url: 'https://www.tiktok.com/@example/video/1',
    title: 'Acrylic wall art',
    text: 'A short caption',
    authorHandle: 'example',
    publishedAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function fakePosts(overrides: Partial<SocialPostReadPort> = {}) {
  return {
    search: vi.fn<SocialPostReadPort['search']>(() => []),
    listByPlatform: vi.fn<SocialPostReadPort['listByPlatform']>(() => []),
    ...overrides,
  };
}

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'product-intelligence-social-ipc-'));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function writeExport(name: string, contents: string): Promise<string> {
  const filePath = join(tempDir, name);
  await writeFile(filePath, contents, 'utf8');
  return filePath;
}

describe('social.importExport', () => {
  it('reads the export and returns the bounded ingest summary', async () => {
    const ndjson = '{"item":1}\n{"item":2}\n';
    const filePath = await writeExport('export.ndjson', ndjson);
    const importZeeschuimer = vi.fn(async () => ({
      ...ingestOutcome({
        status: 'partial' as const,
        errorCount: 1,
        errors: [{ code: 'INVALID_LINE', message: 'bad line', line: 3 }],
        warnings: ['line 2: missing title'],
      }),
      // The service also returns signals; the IPC contract must not leak them.
      signals: [{ id: 'signal-1' }],
    }));
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer },
      posts: fakePosts(),
    });

    const result = await handlers['social.importExport']({ filePath });

    expect(importZeeschuimer).toHaveBeenCalledWith({ ndjson });
    expect(result).toEqual({
      runId: 'run-1',
      status: 'partial',
      recordCount: 2,
      importedCount: 1,
      updatedCount: 1,
      skippedCount: 0,
      errorCount: 1,
      warnings: ['line 2: missing title'],
      errors: [{ code: 'INVALID_LINE', message: 'bad line', line: 3 }],
      postIds: ['post-1', 'post-2'],
    });
    expect(result).not.toHaveProperty('signals');
  });

  it('forwards the subject, window and includeRaw options', async () => {
    const filePath = await writeExport('export.ndjson', '{}\n');
    const importZeeschuimer = vi.fn(async () => ingestOutcome());
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer },
      posts: fakePosts(),
    });

    await handlers['social.importExport']({
      filePath,
      subject: { type: 'listing', id: 'listing-1' },
      window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-10T00:00:00.000Z' },
      includeRaw: true,
    });

    expect(importZeeschuimer).toHaveBeenCalledWith({
      ndjson: '{}\n',
      subject: { type: 'listing', id: 'listing-1' },
      window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-10T00:00:00.000Z' },
      includeRaw: true,
    });
  });

  it('bounds the returned post ids, warnings and errors', async () => {
    const filePath = await writeExport('export.ndjson', '{}\n');
    const importZeeschuimer = vi.fn(async () =>
      ingestOutcome({
        warnings: Array.from({ length: 60 }, (_, index) => `warning-${index}`),
        errors: Array.from({ length: 120 }, (_, index) => ({
          code: 'INVALID_LINE',
          message: `error-${index}`,
          line: index + 1,
        })),
        postIds: Array.from({ length: 150 }, (_, index) => `post-${index}`),
        errorCount: 120,
      }),
    );
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer },
      posts: fakePosts(),
    });

    const result = await handlers['social.importExport']({ filePath });

    expect(result.warnings).toHaveLength(50);
    expect(result.errors).toHaveLength(100);
    expect(result.postIds).toHaveLength(100);
    expect(result.errorCount).toBe(120);
    // The router validates the output against the contract's bounds.
    expect(IpcMap['social.importExport'].output.safeParse(result).success).toBe(true);
  });

  it('rejects a missing file without calling the ingest service', async () => {
    const importZeeschuimer = vi.fn(async () => ingestOutcome());
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer },
      posts: fakePosts(),
    });

    const error = await handlers['social.importExport']({
      filePath: join(tempDir, 'missing.ndjson'),
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'file_not_found' },
    });
    expect(importZeeschuimer).not.toHaveBeenCalled();
  });

  it('rejects a directory', async () => {
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts(),
    });

    await expect(handlers['social.importExport']({ filePath: tempDir })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'not_a_file' },
    });
  });

  it('rejects a file above the size cap', async () => {
    const filePath = await writeExport('huge.ndjson', '');
    await truncate(filePath, SOCIAL_IMPORT_MAX_BYTES + 1);
    const importZeeschuimer = vi.fn(async () => ingestOutcome());
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer },
      posts: fakePosts(),
    });

    const error = await handlers['social.importExport']({ filePath }).catch(
      (caught: unknown) => caught,
    );

    expect(error).toMatchObject({
      code: 'INVALID_INPUT',
      context: { reason: 'file_too_large', maxBytes: SOCIAL_IMPORT_MAX_BYTES },
    });
    expect(importZeeschuimer).not.toHaveBeenCalled();
  });
});

describe('social.listPosts', () => {
  it('lists a platform newest first and clamps the page size', async () => {
    const listByPlatform = vi.fn<SocialPostReadPort['listByPlatform']>(() => [postRow()]);
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts({ listByPlatform }),
    });

    const result = await handlers['social.listPosts']({ platform: 'tiktok', limit: 10_000 });

    expect(listByPlatform).toHaveBeenCalledWith('tiktok', SOCIAL_POSTS_PAGE_SIZE_MAX);
    expect(result).toEqual({
      items: [
        {
          id: 'post-1',
          platform: 'tiktok',
          externalId: 'tt-1',
          kind: 'video',
          url: 'https://www.tiktok.com/@example/video/1',
          title: 'Acrylic wall art',
          text: 'A short caption',
          authorHandle: 'example',
          publishedAt: '2026-12-01T00:00:00.000Z',
          lastSeenAt: '2026-12-10T00:00:00.000Z',
        },
      ],
      total: 1,
      warnings: [],
    });
  });

  it('searches by query with the default page size', async () => {
    const search = vi.fn<SocialPostReadPort['search']>(() => [postRow()]);
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts({ search }),
    });

    const result = await handlers['social.listPosts']({ query: 'wall art' });

    expect(search).toHaveBeenCalledWith('wall art', SOCIAL_POSTS_PAGE_SIZE);
    expect(result.items).toHaveLength(1);
  });

  it('merges every platform and sorts by last seen when no filter is given', async () => {
    const rows: Record<string, SocialPostRow[]> = {
      tiktok: [postRow({ id: 'tt', lastSeenAt: '2026-12-05T00:00:00.000Z' })],
      pinterest: [
        postRow({ id: 'pin', platform: 'pinterest', lastSeenAt: '2026-12-09T00:00:00.000Z' }),
      ],
      reddit: [postRow({ id: 'rd', platform: 'reddit', lastSeenAt: '2026-12-01T00:00:00.000Z' })],
    };
    const listByPlatform = vi.fn<SocialPostReadPort['listByPlatform']>(
      (platform) => rows[platform] ?? [],
    );
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts({ listByPlatform }),
    });

    const result = await handlers['social.listPosts']({ limit: 10 });

    expect(listByPlatform.mock.calls.map(([platform]) => platform)).toEqual([
      'tiktok',
      'pinterest',
      'reddit',
      'instagram',
      'youtube',
      'x',
    ]);
    expect(result.items.map((item) => item.id)).toEqual(['pin', 'tt', 'rd']);
    expect(result.total).toBe(3);
  });

  it('keeps an empty database empty and warns when the read was capped', async () => {
    const empty = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts(),
    });
    await expect(empty['social.listPosts']({})).resolves.toEqual({
      items: [],
      total: 0,
      warnings: [],
    });

    const capped = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts({
        listByPlatform: (platform, limit) =>
          platform === 'tiktok'
            ? [postRow({ id: 'a' }), postRow({ id: 'b' })]
            : Array.from({ length: limit ?? 0 }, (_, index) =>
                postRow({ id: `${platform}-${index}`, platform }),
              ),
      }),
    });
    const result = await capped['social.listPosts']({ platform: 'tiktok', limit: 2 });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toContain('most recent 2');
  });

  it('paginates the sorted merged list', async () => {
    const listByPlatform = vi.fn<SocialPostReadPort['listByPlatform']>((platform) =>
      platform === 'tiktok'
        ? [
            postRow({ id: 'a', lastSeenAt: '2026-12-09T00:00:00.000Z' }),
            postRow({ id: 'b', lastSeenAt: '2026-12-08T00:00:00.000Z' }),
            postRow({ id: 'c', lastSeenAt: '2026-12-07T00:00:00.000Z' }),
          ]
        : [],
    );
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts({ listByPlatform }),
    });

    const result = await handlers['social.listPosts']({ platform: 'tiktok', limit: 1, offset: 1 });

    expect(listByPlatform).toHaveBeenCalledWith('tiktok', 2);
    expect(result.items.map((item) => item.id)).toEqual(['b']);
    expect(result.total).toBe(3);
  });

  it('omits absent fields and truncates a long summary text', async () => {
    const longText = 'x'.repeat(900);
    const handlers = createSocialIpcHandlers({
      ingest: { importZeeschuimer: vi.fn(async () => ingestOutcome()) },
      posts: fakePosts({
        listByPlatform: () => [
          postRow({
            id: 'post-2',
            title: undefined,
            text: longText,
            authorHandle: undefined,
            publishedAt: undefined,
          }),
        ],
      }),
    });

    const [summary] = (await handlers['social.listPosts']({ platform: 'tiktok' })).items;

    expect(summary).toBeDefined();
    expect(summary).not.toHaveProperty('title');
    expect(summary).not.toHaveProperty('authorHandle');
    expect(summary).not.toHaveProperty('publishedAt');
    expect(summary?.text).toHaveLength(501);
    expect(summary?.text?.endsWith('…')).toBe(true);
    expect(
      IpcMap['social.listPosts'].output.safeParse({ items: [summary], total: 1, warnings: [] })
        .success,
    ).toBe(true);
  });
});

describe('social IPC registration', () => {
  it('dispatches both channels through the router with contract validation', async () => {
    const filePath = await writeExport('export.ndjson', '{}\n');
    const importZeeschuimer = vi.fn(async () => ingestOutcome());
    const router = createIpcRouter(
      {
        social: createSocialIpcHandlers({
          ingest: { importZeeschuimer },
          posts: fakePosts({ listByPlatform: () => [postRow()] }),
        }),
      },
      { rendererRoot: '/app/out/renderer' },
    );

    await expect(
      router.invoke('social.importExport', FILE_EVENT, { filePath }),
    ).resolves.toMatchObject({ runId: 'run-1', status: 'completed' });
    await expect(
      router.invoke('social.listPosts', FILE_EVENT, { platform: 'tiktok' }),
    ).resolves.toMatchObject({ total: 1 });

    await expect(
      router.invoke('social.importExport', FILE_EVENT, {
        filePath: '',
      } satisfies SocialImportInput),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('reports an unwired social service as NOT_IMPLEMENTED', async () => {
    const router = createIpcRouter({}, { rendererRoot: '/app/out/renderer' });
    await expect(router.invoke('social.listPosts', FILE_EVENT, {})).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});
