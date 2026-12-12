// @vitest-environment node

import { SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import { createPinterestAdapter } from './pinterest.ts';

const adapter = createPinterestAdapter();
const PAGE_URL = new URL('https://www.pinterest.com/search/pins/?q=ceramic+mug');
const RESPONSE_URL = new URL(
  'https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=%2Fsearch%2Fpins%2F&data=%7B%7D',
);
const CAPTURED_AT = '2026-12-12T05:32:46.522Z';
const FIXTURE_PIN_COUNT = 23;

interface PinterestFixtureBody {
  resource_response: {
    data: {
      results: Record<string, unknown>[];
    };
  };
}

function normalize(body: unknown, pageUrl: URL = PAGE_URL) {
  return adapter.normalize({
    url: RESPONSE_URL,
    body,
    pageUrl,
    capturedAt: CAPTURED_AT,
  });
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Expected an object, got ${String(value)}`);
  }
  return value as Record<string, unknown>;
}

async function loadFixture(): Promise<PinterestFixtureBody> {
  const fixture = await loadSocialFixture<PinterestFixtureBody>('pinterest', 'search');
  return fixture.body;
}

describe('createPinterestAdapter', () => {
  it('declares the proven search capability and canonical URLs', () => {
    expect(adapter.platform).toBe('pinterest');
    expect(adapter.version).toBe('1');
    expect(adapter.capabilities).toEqual({ search: true, detail: false, comments: false });
  });

  it('recognizes Pinterest search and detail pages only', () => {
    const cases: readonly [string, 'search' | 'detail' | 'unknown'][] = [
      ['https://www.pinterest.com/search/pins/?q=mug', 'search'],
      ['https://www.pinterest.com/search/pins', 'search'],
      ['https://m.pinterest.com/search/pins/?q=mug', 'search'],
      ['https://www.pinterest.com/pin/1234567890/', 'detail'],
      ['https://www.pinterest.com/pin/1234567890', 'detail'],
      ['https://www.pinterest.com/pin/1234567890/sent/', 'unknown'],
      ['https://www.pinterest.com/search/boards/?q=mug', 'unknown'],
      ['https://www.pinterest.com/', 'unknown'],
      ['https://example.test/search/pins/', 'unknown'],
      ['https://notpinterest.com/search/pins/', 'unknown'],
    ];

    for (const [url, kind] of cases) {
      expect(adapter.matchesPage(new URL(url))).toBe(kind);
    }
  });

  it('builds the captured search URL and encodes the query', () => {
    expect(adapter.buildSearchUrl('ceramic mug')).toBe(
      'https://www.pinterest.com/search/pins/?q=ceramic%20mug',
    );
    expect(adapter.buildSearchUrl('  a&b=c  ')).toBe(
      'https://www.pinterest.com/search/pins/?q=a%26b%3Dc',
    );
    expect(adapter.buildSearchUrl('   ')).toBeUndefined();
  });

  it('matches only the captured BaseSearchResource path', () => {
    expect(adapter.matchesResponse(RESPONSE_URL)).toBe(true);
    expect(
      adapter.matchesResponse(
        new URL('https://www.pinterest.com/resource/BaseSearchResource/get/'),
      ),
    ).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://www.pinterest.com/resource/BaseSearchResource/get')),
    ).toBe(true);
    expect(
      adapter.matchesResponse(new URL('https://m.pinterest.com/resource/BaseSearchResource/get/')),
    ).toBe(true);

    for (const url of [
      'https://www.pinterest.com/resource/BaseSearchResource/get/extra',
      'https://www.pinterest.com/resource/BaseSearchResource/other/',
      'https://www.pinterest.com/resource/RelatedPinFeedResource/get/',
      'https://example.test/resource/BaseSearchResource/get/',
    ]) {
      expect(adapter.matchesResponse(new URL(url))).toBe(false);
    }
  });
});

describe('Pinterest search fixture replay', () => {
  it('turns every captured result into a schema-valid pin', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const result = normalize(body);

    expect(result.warnings).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.posts).toHaveLength(results.length);
    expect(result.posts).toHaveLength(FIXTURE_PIN_COUNT);

    for (const post of result.posts) {
      expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
      expect(post.platform).toBe('pinterest');
      expect(post.kind).toBe('pin');
      expect(post.url).toMatch(/^https:\/\/www\.pinterest\.com\/pin\/.+\/$/);
    }
  });

  it('maps the first pin id, canonical URL, text, author and media', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const firstPin = results[0] as Record<string, unknown>;
    const result = normalize(body);
    const first = result.posts[0];

    expect(first).toBeDefined();
    if (first === undefined) {
      return;
    }

    expect(first.externalId).toBe(String(firstPin['id']));
    expect(first.url).toBe(`https://www.pinterest.com/pin/${String(firstPin['id'])}/`);
    expect(first.title).toBeUndefined();
    expect(first.text).toBe(String(firstPin['description']).trim());
    expect(first.publishedAt).toBeUndefined();

    const pinner = asRecord(firstPin['pinner']);
    expect(first.author).toEqual({
      externalId: String(pinner['id']),
      handle: String(pinner['username']),
      displayName: String(pinner['full_name']),
    });

    const orig = asRecord(asRecord(firstPin['images'])['orig']);
    expect(first.media).toEqual([{ type: 'image', url: orig['url'] }]);

    expect(first.attributes).toEqual({
      domain: firstPin['domain'],
      boardId: String(asRecord(firstPin['board'])['id']),
      type: firstPin['type'],
    });
  });

  it('keeps a title only when the fixture has one', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const result = normalize(body);
    const titledIndex = results.findIndex(
      (pin) => typeof pin['title'] === 'string' && pin['title'].trim().length > 0,
    );

    expect(titledIndex).toBeGreaterThanOrEqual(0);
    const expected = String(results[titledIndex]?.['title']).trim();
    expect(result.posts[titledIndex]?.title).toBe(expected);

    for (const [index, pin] of results.entries()) {
      if (typeof pin['title'] === 'string' && pin['title'].trim().length > 0) {
        continue;
      }
      expect(result.posts[index]?.title).toBeUndefined();
    }
  });

  it('maps each fixture reaction_counts "1" bucket to likeCount', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const result = normalize(body);

    for (const [index, pin] of results.entries()) {
      const reactionCounts = asRecord(pin['reaction_counts']);
      const likeCount = reactionCounts['1'];

      if (typeof likeCount === 'number') {
        expect(result.posts[index]?.metrics).toEqual({ likeCount });
      } else {
        expect(result.posts[index]?.metrics).toBeUndefined();
      }
    }
  });

  it('keeps the external link as a product link when the fixture exposes one', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const result = normalize(body);
    const linkedIndex = results.findIndex((pin) => typeof pin['link'] === 'string');

    expect(linkedIndex).toBeGreaterThanOrEqual(0);
    expect(result.posts[linkedIndex]?.productLinks).toEqual([
      String(results[linkedIndex]?.['link']),
    ]);
  });

  it('never derives product links from description text', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const first = results[0];
    if (first !== undefined) {
      delete first['link'];
      first['description'] = 'Read more at https://example.com/mug and https://example.org/cup';
    }

    const result = normalize(body);

    expect(result.posts[0]?.text).toContain('https://example.com/mug');
    expect(result.posts[0]?.productLinks).toBeUndefined();
  });

  it('maps a parseable created_at value to publishedAt', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    const first = results[0];
    if (first !== undefined) {
      first['created_at'] = '2025-05-01T12:00:00.000Z';
    }

    const result = normalize(body);

    expect(result.posts[0]?.publishedAt).toBe('2025-05-01T12:00:00.000Z');
  });

  it('leaves title and text absent when the response omits them', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    for (const pin of results) {
      delete pin['title'];
      delete pin['description'];
    }

    const result = normalize(body);

    expect(result.posts).toHaveLength(results.length);
    for (const post of result.posts) {
      expect(post).not.toHaveProperty('title');
      expect(post).not.toHaveProperty('text');
    }
  });

  it('warns and returns no records for an unknown response shape', () => {
    const bodies: readonly unknown[] = [
      null,
      {},
      { resource_response: {} },
      { resource_response: { data: {} } },
      { resource_response: { data: { results: 'not-an-array' } } },
      { results: [] },
    ];

    for (const body of bodies) {
      const result = normalize(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/Pinterest/);
      expect(result.warnings[0]).toMatch(/resource_response\.data\.results/);
    }
  });

  it('drops a pin with no usable id and reports it', async () => {
    const body = await loadFixture();
    const results = body.resource_response.data.results;
    if (results[0] !== undefined) {
      delete results[0]['id'];
    }
    if (results[1] !== undefined) {
      results[1]['id'] = '../escape';
    }

    const result = normalize(body);

    expect(result.posts).toHaveLength(results.length - 2);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toMatch(/no usable pin id/);
  });
});
