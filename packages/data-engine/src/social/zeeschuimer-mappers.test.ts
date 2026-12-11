import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  buildZeeschuimerCaptureId,
  mapZeeschuimerRecord,
  ZEESCHUIMER_PROVIDER,
  type ZeeschuimerMapResult,
  type ZeeschuimerMapSuccess,
} from './zeeschuimer-mappers.ts';

const fixtureDir = fileURLToPath(
  new URL('../../../../tests/fixtures/social/zeeschuimer/', import.meta.url),
);

async function readFixture(name: string): Promise<string> {
  return readFile(join(fixtureDir, name), 'utf8');
}

function fixtureLines(content: string): string[] {
  return content.split('\n');
}

function lineAt(lines: string[], index: number): string {
  const line = lines[index];
  if (line === undefined) {
    throw new Error(`Missing fixture line ${index + 1}`);
  }
  return line;
}

function parseLine(content: string, index: number): Record<string, unknown> {
  return JSON.parse(lineAt(fixtureLines(content), index)) as Record<string, unknown>;
}

function mapOk(raw: unknown): ZeeschuimerMapSuccess {
  const result: ZeeschuimerMapResult = mapZeeschuimerRecord(raw);
  if (!result.ok) {
    throw new Error(`Expected success, got ${result.code}: ${result.message}`);
  }
  return result;
}

function warningCodes(result: ZeeschuimerMapSuccess): string[] {
  return result.warnings.map((warning) => warning.code);
}

function epochIso(seconds: number): string {
  return new Date(seconds * 1000).toISOString();
}

function expectFailure(raw: unknown, code: string): void {
  const result = mapZeeschuimerRecord(raw);
  expect(result.ok).toBe(false);
  if (result.ok) {
    return;
  }
  expect(result.code).toBe(code);
}

function withMeta(
  line: Record<string, unknown>,
  metaPatch: Record<string, unknown>,
): Record<string, unknown> {
  const meta = line.__import_meta;
  return {
    ...line,
    __import_meta: {
      ...(typeof meta === 'object' && meta !== null ? meta : {}),
      ...metaPatch,
    },
  };
}

describe('mapZeeschuimerRecord - TikTok', () => {
  it('maps a complete item', async () => {
    const lines = fixtureLines(await readFixture('tiktok.ndjson'));
    const result = mapOk(parseLine(await readFixture('tiktok.ndjson'), 0));
    const record = result.record;

    expect(lines).toHaveLength(4);
    expect(record.schemaVersion).toBe(1);
    expect(record.platform).toBe('tiktok');
    expect(record.externalId).toBe('7300000000000000001');
    expect(record.kind).toBe('short');
    expect(record.url).toBe(
      'https://www.tiktok.com/@demo_ceramics_studio/video/7300000000000000001',
    );
    expect(record.title).toBeUndefined();
    expect(record.text).toBe(
      'Glazed ceramic mug styling for a small kitchen — #ceramics #kitchenware',
    );
    expect(record.author).toEqual({
      externalId: 'tt-author-0001',
      handle: 'demo_ceramics_studio',
      displayName: 'Demo Ceramics Studio',
      followerCount: 1240,
    });
    expect(record.publishedAt).toBe(epochIso(1765280000));
    expect(record.metrics).toEqual({
      viewCount: 15200,
      likeCount: 840,
      commentCount: 64,
      shareCount: 51,
      saveCount: 120,
    });
    expect(record.hashtags).toEqual(['ceramics', 'kitchenware']);
    expect(record.mentions).toBeUndefined();
    expect(record.media).toEqual([
      { type: 'thumbnail', url: 'https://cdn.example.test/tiktok/cover-0001.jpg' },
      { type: 'thumbnail', url: 'https://cdn.example.test/tiktok/cover-0001-dyn.jpg' },
    ]);
    expect(record.productLinks).toEqual(['https://shop.example.test/products/ceramic-mug']);
    expect(record.attributes).toEqual({
      durationSeconds: 23,
      musicTitle: 'Synthetic Loop',
      musicAuthor: 'Demo Audio',
    });
    expect(record.provenance).toEqual({
      accessMethod: 'user-assisted',
      provider: ZEESCHUIMER_PROVIDER,
      sourceUrl: 'https://www.tiktok.com/@demo_ceramics_studio/video/7300000000000000001',
      authState: 'unknown',
      capturedAt: epochIso(1765500100),
    });
    expect(record.captureId).toMatch(/^capture-[a-f0-9]{32}$/);
    expect(record.raw).toBeUndefined();
    expect(result.warnings).toEqual([]);
  });

  it('omits absent optional fields and keeps observed counters', async () => {
    const result = mapOk(parseLine(await readFixture('tiktok.ndjson'), 1));
    const record = result.record;

    expect(record.externalId).toBe('7300000000000000002');
    expect(record.author).toEqual({
      externalId: 'tt-author-0002',
      handle: 'demo_stoneware_lab',
      displayName: 'Demo Stoneware Lab',
    });
    expect(record.metrics).toEqual({ viewCount: 4200, likeCount: 190, commentCount: 12 });
    expect(record.hashtags).toEqual(['stoneware']);
    expect(record.media).toBeUndefined();
    expect(record.productLinks).toBeUndefined();
    expect(record.attributes).toBeUndefined();
    expect(record.publishedAt).toBe(epochIso(1765400000));
  });
});

describe('mapZeeschuimerRecord - Instagram', () => {
  it('maps an image post and picks the largest image candidate', async () => {
    const result = mapOk(parseLine(await readFixture('instagram.ndjson'), 0));
    const record = result.record;

    expect(record.platform).toBe('instagram');
    expect(record.externalId).toBe('17890000000000001');
    expect(record.kind).toBe('image');
    expect(record.url).toBe('https://www.instagram.com/p/DEMO0001/');
    expect(record.text).toBe(
      'Small-space coffee corner with a stoneware mug. #slowmorning #ceramics',
    );
    expect(record.author).toEqual({
      externalId: 'ig-user-0001',
      handle: 'demo_slowliving',
      displayName: 'Demo Slow Living',
    });
    expect(record.metrics).toEqual({ likeCount: 532, commentCount: 18 });
    expect(record.media).toEqual([
      {
        type: 'image',
        url: 'https://cdn.example.test/instagram/img-0001-1080.jpg',
        width: 1080,
        height: 1080,
      },
    ]);
    expect(record.hashtags).toEqual(['slowmorning', 'ceramics']);
    expect(record.attributes).toEqual({
      mediaType: 1,
      productType: 'feed',
      shortcode: 'DEMO0001',
    });
    expect(record.publishedAt).toBe(epochIso(1765400000));
  });

  it('maps a reel and omits an absent comment count', async () => {
    const result = mapOk(parseLine(await readFixture('instagram.ndjson'), 1));
    const record = result.record;

    expect(record.kind).toBe('video');
    expect(record.url).toBe('https://www.instagram.com/reel/DEMO0002/');
    expect(record.metrics).toEqual({ likeCount: 210 });
    expect(record.media).toEqual([
      {
        type: 'video',
        url: 'https://cdn.example.test/instagram/video-0002.mp4',
        width: 720,
        height: 1280,
      },
    ]);
    expect(record.author).toEqual({ externalId: 'ig-user-0002', handle: 'demo_clay_club' });
  });

  it('fails explicitly when no media kind is recognizable', () => {
    expectFailure(
      {
        data: { id: 'ig-1', pk: 'ig-1', caption: { text: 'text only' } },
        __import_meta: {
          source_platform: 'instagram',
          item_id: 'ig-1',
          timestamp_collected: 1765500500,
          source_platform_url: 'https://www.instagram.com/p/ig-1/',
        },
      },
      'MISSING_MEDIA_KIND',
    );
  });
});

describe('mapZeeschuimerRecord - X', () => {
  it('maps a tweet with entities and media', async () => {
    const result = mapOk(parseLine(await readFixture('x.ndjson'), 0));
    const record = result.record;

    expect(record.platform).toBe('x');
    expect(record.externalId).toBe('1900000000000000001');
    expect(record.kind).toBe('post');
    expect(record.url).toBe('https://x.com/demo_homeware/status/1900000000000000001');
    expect(record.text).toBe(
      'Tested a stoneware mug for a week. Holds heat well; the handle is small. #ceramics #kitchen',
    );
    expect(record.language).toBe('en');
    expect(record.publishedAt).toBe('2025-12-10T18:15:00.000Z');
    expect(record.metrics).toEqual({
      likeCount: 142,
      repostCount: 27,
      commentCount: 11,
      quoteCount: 4,
    });
    expect(record.author).toEqual({
      externalId: 'x-user-0001',
      handle: 'demo_homeware',
      displayName: 'Demo Homeware',
      followerCount: 3200,
    });
    expect(record.hashtags).toEqual(['ceramics', 'kitchen']);
    expect(record.mentions).toEqual(['demo_ceramics_studio']);
    expect(record.media).toEqual([
      { type: 'image', url: 'https://cdn.example.test/x/media-0001.jpg' },
    ]);
  });

  it('keeps an observed zero while omitting absent counters', async () => {
    const result = mapOk(parseLine(await readFixture('x.ndjson'), 1));
    const record = result.record;

    expect(record.metrics).toEqual({ likeCount: 18, repostCount: 2, commentCount: 0 });
    expect(record.hashtags).toBeUndefined();
    expect(record.mentions).toBeUndefined();
    expect(record.media).toBeUndefined();
    expect(record.author).toEqual({
      externalId: 'x-user-0002',
      handle: 'demo_dailybrew',
      displayName: 'Demo Daily Brew',
    });
  });
});

describe('mapZeeschuimerRecord - Pinterest', () => {
  it('maps a complete pin', async () => {
    const result = mapOk(parseLine(await readFixture('pinterest.ndjson'), 0));
    const record = result.record;

    expect(record.platform).toBe('pinterest');
    expect(record.externalId).toBe('900000000000000001');
    expect(record.kind).toBe('pin');
    expect(record.url).toBe('https://www.pinterest.com/pin/900000000000000001/');
    expect(record.title).toBe('Minimal ceramic mug shelf');
    expect(record.text).toBe(
      'Warm neutral kitchen shelf with handmade stoneware mugs. #ceramics #kitchenstorage',
    );
    expect(record.publishedAt).toBe('2025-12-11T09:20:00.000Z');
    expect(record.metrics).toEqual({ saveCount: 348, likeCount: 41, commentCount: 6 });
    expect(record.author).toEqual({
      externalId: 'pin-user-0001',
      handle: 'demo_pinboard',
      displayName: 'Demo Pinboard',
    });
    expect(record.hashtags).toEqual(['ceramics', 'kitchenstorage']);
    expect(record.media).toEqual([
      {
        type: 'image',
        url: 'https://cdn.example.test/pinterest/pin-0001-orig.jpg',
        width: 1200,
        height: 1800,
      },
    ]);
    expect(record.productLinks).toEqual(['https://shop.example.test/products/stoneware-mug-set']);
    expect(record.attributes).toEqual({
      boardId: 'pin-board-0001',
      boardName: 'Kitchen Ideas',
      reactionCount: 41,
    });
  });

  it('maps a sparse pin and omits everything that is not observed', async () => {
    const result = mapOk(parseLine(await readFixture('pinterest.ndjson'), 1));
    const record = result.record;

    expect(record.title).toBe('Speckled stoneware mug, demo pin');
    expect(record.text).toBeUndefined();
    expect(record.metrics).toEqual({ saveCount: 12 });
    expect(record.media).toBeUndefined();
    expect(record.productLinks).toBeUndefined();
    expect(record.attributes).toBeUndefined();
    expect(record.author).toEqual({ externalId: 'pin-user-0002', handle: 'demo_clay_archive' });
    expect(warningCodes(result)).not.toContain('MISSING_PUBLISHED_AT');
  });
});

describe('mapZeeschuimerRecord - meta and failures', () => {
  it('normalizes the twitter alias only through the explicit table', async () => {
    const line = withMeta(parseLine(await readFixture('x.ndjson'), 0), {
      source_platform: 'twitter',
    });
    const result = mapOk(line);

    expect(result.record.platform).toBe('x');
    expect(result.warnings).toContainEqual({
      code: 'PLATFORM_ALIAS',
      message: 'source_platform "twitter" normalized to "x"',
    });
  });

  it('rejects unknown platforms without fuzzy matching', async () => {
    expectFailure(parseLine(await readFixture('malformed.ndjson'), 1), 'UNKNOWN_PLATFORM');
  });

  it('rejects missing __import_meta', async () => {
    expectFailure(parseLine(await readFixture('malformed.ndjson'), 2), 'MISSING_IMPORT_META');
  });

  it('rejects a missing item id', async () => {
    expectFailure(parseLine(await readFixture('malformed.ndjson'), 3), 'MISSING_EXTERNAL_ID');
  });

  it('rejects a payload id that contradicts __import_meta.item_id', async () => {
    const line = withMeta(parseLine(await readFixture('tiktok.ndjson'), 0), {
      item_id: '7300000000000000999',
    });
    expectFailure(line, 'ITEM_ID_MISMATCH');
  });

  it('rejects a non-object line', () => {
    expectFailure(null, 'MISSING_IMPORT_META');
    expectFailure([], 'MISSING_IMPORT_META');
  });

  it('rejects a missing data wrapper', () => {
    expectFailure(
      {
        __import_meta: {
          source_platform: 'tiktok',
          item_id: '1',
          timestamp_collected: 1765500100,
          source_platform_url: 'https://www.tiktok.com/@demo/video/1',
        },
      },
      'UNSUPPORTED_PAYLOAD_SHAPE',
    );
  });

  it('rejects a non-string meta item_id', async () => {
    const line = withMeta(parseLine(await readFixture('tiktok.ndjson'), 0), { item_id: 123 });
    expectFailure(line, 'INVALID_META');
  });

  it('rejects disagreeing Instagram id and pk fields', () => {
    expectFailure(
      {
        data: {
          id: 'ig-1',
          pk: 'ig-2',
          media_type: 1,
          owner: { id: 'ig-user-1' },
        },
        __import_meta: {
          source_platform: 'instagram',
          item_id: 'ig-1',
          timestamp_collected: 1765500500,
          source_platform_url: 'https://www.instagram.com/p/ig-1/',
        },
      },
      'ITEM_ID_MISMATCH',
    );
  });

  it('rejects a numeric-string timestamp_collected', async () => {
    const line = withMeta(parseLine(await readFixture('tiktok.ndjson'), 0), {
      timestamp_collected: '1765500100',
    });
    expectFailure(line, 'INVALID_META');
  });

  it('rejects a missing source_platform_url', async () => {
    const raw = parseLine(await readFixture('tiktok.ndjson'), 0);
    const meta = raw.__import_meta as Record<string, unknown>;
    delete meta.source_platform_url;
    expectFailure(raw, 'INVALID_META');
  });

  it('builds a documented permalink when the meta URL is unusable', async () => {
    const line = withMeta(parseLine(await readFixture('tiktok.ndjson'), 0), {
      source_platform_url: 'not a url',
    });
    const result = mapOk(line);

    expect(result.record.url).toBe(
      'https://www.tiktok.com/@demo_ceramics_studio/video/7300000000000000001',
    );
    expect(result.record.provenance.sourceUrl).toBe(result.record.url);
  });

  it('fails with MISSING_URL when neither a meta URL nor a permalink is available', async () => {
    const line = withMeta(parseLine(await readFixture('tiktok.ndjson'), 0), {
      source_platform_url: 'not a url',
    });
    const data = line.data as Record<string, unknown>;
    const author = data.author as Record<string, unknown>;
    delete author.uniqueId;
    expectFailure(line, 'MISSING_URL');
  });
});

describe('mapZeeschuimerRecord - determinism and raw', () => {
  it('derives a stable capture id from platform, item id and collection time', async () => {
    const content = await readFixture('tiktok.ndjson');
    const first = mapOk(parseLine(content, 0)).record;
    const second = mapOk(parseLine(content, 0)).record;
    const laterObservation = mapOk(parseLine(content, 2)).record;

    expect(first.captureId).toBe(second.captureId);
    expect(first.captureId).toBe(
      buildZeeschuimerCaptureId('tiktok', '7300000000000000001', 1765500100),
    );
    expect(laterObservation.externalId).toBe(first.externalId);
    expect(laterObservation.captureId).not.toBe(first.captureId);
    expect(laterObservation.provenance.capturedAt).toBe(epochIso(1765500400));
  });

  it('omits raw by default and never includes __import_meta when enabled', async () => {
    const line = parseLine(await readFixture('tiktok.ndjson'), 0);
    const withoutRaw = mapOk(line).record;
    const withRawResult = mapZeeschuimerRecord(line, { includeRaw: true });
    expect(withRawResult.ok).toBe(true);
    if (!withRawResult.ok) {
      return;
    }
    const withRaw = withRawResult.record;

    expect(withoutRaw.raw).toBeUndefined();
    expect(withRaw.raw).toBeDefined();
    expect(JSON.stringify(withRaw.raw)).not.toContain('__import_meta');
  });

  it('omits raw that exceeds the configured cap and warns', async () => {
    const line = parseLine(await readFixture('tiktok.ndjson'), 0);
    const result = mapZeeschuimerRecord(line, { includeRaw: true, maxRawChars: 20 });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.record.raw).toBeUndefined();
    expect(warningCodes(result)).toContain('VALUE_TRUNCATED');
  });
});
