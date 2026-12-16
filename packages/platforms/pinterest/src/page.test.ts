// @vitest-environment node

import { SocialCaptureCommentSchema, SocialCaptureRecordSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { loadSocialFixture } from '../../../../tests/setup/social-fixtures.ts';
import { readEmbeddedSnapshot } from '../../../../apps/extension/social/snapshot.ts';
import { createPinterestAdapter } from './page.ts';

const adapter = createPinterestAdapter();
const PAGE_URL = new URL('https://www.pinterest.com/search/pins/?q=ceramic+mug');
const RESPONSE_URL = new URL(
  'https://www.pinterest.com/resource/BaseSearchResource/get/?source_url=%2Fsearch%2Fpins%2F&data=%7B%7D',
);
const DETAIL_RESPONSE_URL = new URL(
  'https://www.pinterest.com/resource/PinResource/get/?source_url=%2Fpin%2F&data=%7B%7D',
);
const DETAIL_PAGE_URL = new URL('https://www.pinterest.com/pin/id:620643ddb0ec/');
const COMMENTS_RESPONSE_URL = new URL(
  'https://www.pinterest.com/resource/UnifiedCommentsResource/get/?source_url=%2Fpin%2F&data=%7B%7D',
);
const CAPTURED_AT = '2026-12-12T05:32:46.522Z';
const FIXTURE_PIN_COUNT = 23;
const FIXTURE_COMMENT_COUNT = 10;

/**
 * The sanitizer cannot normalize the raw `created_at` because the capture tool
 * redacted part of the date text, so it commits an opaque `str:` pseudonym.
 * The same pin in the raw embedded snapshot kept `Sat, 04 May 2024 17:13:46
 * +0000`; replay restores that real timestamp shape where publishedAt mapping
 * is under test. It is never invented by the adapter.
 */
const CAPTURED_DETAIL_CREATED_AT = 'Sat, 04 May 2024 17:13:46 +0000';
const CAPTURED_DETAIL_CREATED_AT_ISO = '2024-05-04T17:13:46.000Z';

interface PinterestFixtureBody {
  resource_response: {
    data: {
      results: Record<string, unknown>[];
    };
  };
}

interface PinterestDetailFixtureBody {
  resource_response: {
    data: Record<string, unknown>;
  };
}

interface PinterestCommentsFixtureBody {
  resource_response: {
    data: Record<string, unknown>[];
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

function normalizeDetail(body: unknown, pageUrl: URL = DETAIL_PAGE_URL) {
  return adapter.normalize({
    url: DETAIL_RESPONSE_URL,
    body,
    pageUrl,
    capturedAt: CAPTURED_AT,
  });
}

function normalizeComments(body: unknown, pageUrl: URL) {
  return adapter.normalize({
    url: COMMENTS_RESPONSE_URL,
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

async function loadDetailFixture(): Promise<PinterestDetailFixtureBody> {
  const fixture = await loadSocialFixture<PinterestDetailFixtureBody>('pinterest', 'detail');
  return fixture.body;
}

async function loadDetailCommentPin(): Promise<PinterestDetailFixtureBody> {
  const fixture = await loadSocialFixture<PinterestDetailFixtureBody>(
    'pinterest',
    'detail-comment-pin',
  );
  return fixture.body;
}

async function loadCommentsFixture(): Promise<PinterestCommentsFixtureBody> {
  const fixture = await loadSocialFixture<PinterestCommentsFixtureBody>('pinterest', 'comments');
  return fixture.body;
}

function detailPin(body: PinterestDetailFixtureBody): Record<string, unknown> {
  return asRecord(body.resource_response.data);
}

function pinPageUrl(pin: Record<string, unknown>): URL {
  return new URL(`https://www.pinterest.com/pin/${String(pin['id'])}/`);
}

function pageScope(value: Record<string, unknown>): Window & typeof globalThis {
  return value as unknown as Window & typeof globalThis;
}

describe('createPinterestAdapter', () => {
  it('declares the proven search, detail and comments capabilities and canonical URLs', () => {
    expect(adapter.platform).toBe('pinterest');
    expect(adapter.version).toBe('3');
    expect(adapter.capabilities).toEqual({ search: true, detail: true, comments: true });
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

  it('matches exactly the captured BaseSearchResource, PinResource and UnifiedCommentsResource paths', () => {
    for (const url of [
      'https://www.pinterest.com/resource/BaseSearchResource/get/',
      'https://www.pinterest.com/resource/BaseSearchResource/get',
      'https://m.pinterest.com/resource/BaseSearchResource/get/',
      'https://www.pinterest.com/resource/PinResource/get/',
      'https://www.pinterest.com/resource/PinResource/get',
      'https://m.pinterest.com/resource/PinResource/get/',
      'https://de.pinterest.com/resource/PinResource/get/',
      'https://www.pinterest.com/resource/UnifiedCommentsResource/get/',
      'https://www.pinterest.com/resource/UnifiedCommentsResource/get',
      'https://m.pinterest.com/resource/UnifiedCommentsResource/get/',
    ]) {
      expect(adapter.matchesResponse(new URL(url))).toBe(true);
    }

    for (const url of [
      'https://www.pinterest.com/resource/BaseSearchResource/get/extra',
      'https://www.pinterest.com/resource/PinResource/get/extra',
      'https://www.pinterest.com/resource/PinResource/get//',
      'https://www.pinterest.com/resource/UnifiedCommentsResource/get/extra',
      'https://www.pinterest.com/resource/UnifiedCommentsResource/get//',
      'https://www.pinterest.com/resource/PinResource/other/',
      'https://www.pinterest.com/resource/UnifiedCommentsResource/other/',
      'https://www.pinterest.com/resource/RelatedPinFeedResource/get/',
      'https://example.test/resource/UnifiedCommentsResource/get/',
      'https://notpinterest.com/resource/UnifiedCommentsResource/get/',
      'https://pinterest.com.evil.test/resource/UnifiedCommentsResource/get/',
      'http://www.pinterest.com/resource/UnifiedCommentsResource/get/',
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
      avatarUrl: pinner['image_medium_url'],
      followerCount: pinner['follower_count'],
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

describe('Pinterest detail fixture replay', () => {
  it('maps the captured PinResource body into exactly one schema-valid pin', async () => {
    const body = await loadDetailFixture();
    const pin = detailPin(body);
    pin['created_at'] = CAPTURED_DETAIL_CREATED_AT;
    const result = normalizeDetail(body);

    expect(result.warnings).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.posts).toHaveLength(1);

    const post = result.posts[0];
    expect(post).toBeDefined();
    if (post === undefined) {
      return;
    }

    expect(SocialCaptureRecordSchema.safeParse(post).success).toBe(true);
    expect(post.platform).toBe('pinterest');
    expect(post.kind).toBe('pin');
    expect(post.externalId).toBe(String(pin['id']));
    expect(post.url).toBe(`https://www.pinterest.com/pin/${String(pin['id'])}/`);
    expect(post.title).toBe(String(pin['title']));
    expect(post.text).toBe(String(pin['description']));
    expect(post.publishedAt).toBe(CAPTURED_DETAIL_CREATED_AT_ISO);

    const pinner = asRecord(pin['pinner']);
    expect(post.author).toEqual({
      externalId: String(pinner['id']),
      handle: String(pinner['username']),
      displayName: String(pinner['full_name']),
      ...(typeof pinner['image_medium_url'] === 'string'
        ? { avatarUrl: pinner['image_medium_url'] }
        : {}),
    });

    const orig = asRecord(asRecord(pin['images'])['orig']);
    expect(post.media).toEqual([{ type: 'image', url: orig['url'] }]);
    expect(post.productLinks).toEqual([pin['link']]);

    // Captured counters: reaction_counts["1"] = 12, aggregated saves = 754.
    expect(post.metrics).toEqual({ likeCount: 12, saveCount: 754 });
    expect(post.metrics).not.toHaveProperty('commentCount');

    expect(post.provenance).toMatchObject({
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: DETAIL_PAGE_URL.href,
      capturedAt: CAPTURED_AT,
    });

    const board = asRecord(pin['board']);
    expect(post.attributes).toMatchObject({
      domain: pin['domain'],
      boardId: String(board['id']),
      board: {
        id: String(board['id']),
        name: board['name'],
        type: board['type'],
      },
      type: pin['type'],
      currency: pin['price_currency'],
    });

    const richMetadata = asRecord(asRecord(pin['rich_metadata']));
    const richAttributes = asRecord(post.attributes?.['richMetadata']);
    expect(richAttributes).toMatchObject({
      siteName: richMetadata['site_name'],
      description: richMetadata['description'],
      aggregateRating: {
        id: String(asRecord(richMetadata['aggregate_rating'])['id']),
        type: asRecord(richMetadata['aggregate_rating'])['type'],
      },
    });

    const product = asRecord((richMetadata['products'] as unknown[])[0]);
    const offer = asRecord((product['offers'] as unknown[])[0]);
    const products = richAttributes['products'] as unknown[];
    expect(products).toHaveLength(1);
    expect(products[0]).toMatchObject({
      id: String(product['id']),
      itemId: String(product['item_id']),
      name: product['name'],
      type: product['type'],
    });

    const offers = asRecord(products[0])['offers'] as unknown[];
    expect(offers).toEqual([
      {
        id: String(offer['id']),
        type: offer['type'],
        priceValue: offer['price_value'],
        priceCurrency: offer['price_currency'],
      },
    ]);

    // Product metadata is embedded in attributes, never emitted as a record.
    expect(result.posts.map((entry) => entry.externalId)).toEqual([String(pin['id'])]);
  });

  it('does not fabricate publishedAt from an opaque sanitizer pseudonym', async () => {
    const body = await loadDetailFixture();
    const result = normalizeDetail(body);

    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.publishedAt).toBeUndefined();
  });

  it('maps detail-only comment and favorite counters when present', async () => {
    const body = await loadDetailFixture();
    const pin = detailPin(body);
    delete pin['reaction_counts'];
    pin['favorite_user_count'] = 31;
    asRecord(pin['aggregated_pin_data'])['comment_count'] = 7;

    const result = normalizeDetail(body);
    const post = result.posts[0];

    expect(result.warnings).toEqual([]);
    expect(post?.metrics).toEqual({ likeCount: 31, commentCount: 7, saveCount: 754 });
  });

  it('replays the same real pin from an embedded resource_response.data.pins[] snapshot', async () => {
    const body = await loadDetailFixture();
    const pin = detailPin(body);
    pin['created_at'] = CAPTURED_DETAIL_CREATED_AT;
    const related = { ...pin, id: 'related-pin' };
    const embeddedBody = { resource_response: { data: { pins: [related, pin] } } };
    const result = adapter.normalize({
      url: DETAIL_PAGE_URL,
      body: embeddedBody,
      pageUrl: DETAIL_PAGE_URL,
      capturedAt: CAPTURED_AT,
      source: 'embedded',
    });

    expect(result.warnings).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.posts).toHaveLength(1);

    const post = result.posts[0];
    expect(post).toMatchObject({
      externalId: String(pin['id']),
      title: pin['title'],
      text: pin['description'],
      publishedAt: CAPTURED_DETAIL_CREATED_AT_ISO,
      productLinks: [pin['link']],
      metrics: { likeCount: 12, saveCount: 754 },
      provenance: {
        sourceUrl: DETAIL_PAGE_URL.href,
        capturedAt: CAPTURED_AT,
      },
    });
    expect(post?.attributes?.['boardId']).toBe(String(asRecord(pin['board'])['id']));
    expect(post?.attributes?.['board']).toBeDefined();
  });

  it('normalizes the exact readEmbeddedSnapshot { pins: [...] } output shape', async () => {
    const body = await loadDetailFixture();
    const pin = detailPin(body);
    pin['created_at'] = CAPTURED_DETAIL_CREATED_AT;
    const pageUrl = pinPageUrl(pin);
    const snapshot = readEmbeddedSnapshot(
      pageScope({
        __PWS_INITIAL_PROPS__: {
          initialReduxState: { pins: { [String(pin['id'])]: pin } },
        },
      }),
      pageUrl,
    );

    expect(snapshot).toEqual({ platform: 'pinterest', body: { pins: [pin] } });
    const result = adapter.normalize({
      url: pageUrl,
      body: snapshot?.body,
      pageUrl,
      capturedAt: CAPTURED_AT,
      source: 'embedded',
    });

    expect(result.warnings).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]).toMatchObject({
      externalId: String(pin['id']),
      title: pin['title'],
      text: pin['description'],
      publishedAt: CAPTURED_DETAIL_CREATED_AT_ISO,
      metrics: { likeCount: 12, saveCount: 754 },
      provenance: {
        sourceUrl: pageUrl.href,
        capturedAt: CAPTURED_AT,
      },
    });
  });

  it('drops a PinResource detail pin that does not match the page id', async () => {
    const body = await loadDetailFixture();
    const result = normalizeDetail(
      body,
      new URL('https://www.pinterest.com/pin/2814818510119190/'),
    );

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(
      /does not match the focal pin "2814818510119190" in the page URL/,
    );
  });

  it('drops an embedded pins array that has no pin matching the page id', async () => {
    const body = await loadDetailFixture();
    const pin = detailPin(body);
    const pageUrl = new URL('https://www.pinterest.com/pin/2814818510119190/');
    const result = adapter.normalize({
      url: pageUrl,
      body: { pins: [pin] },
      pageUrl,
      capturedAt: CAPTURED_AT,
      source: 'embedded',
    });

    expect(result.posts).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/does not match the focal pin/);
  });

  it('keeps only the focal pin from an embedded pins array', async () => {
    const body = await loadDetailFixture();
    const pin = detailPin(body);
    const related = { ...pin, id: 'related-pin' };
    const pageUrl = pinPageUrl(pin);
    const result = adapter.normalize({
      url: pageUrl,
      body: { pins: [related, pin] },
      pageUrl,
      capturedAt: CAPTURED_AT,
      source: 'embedded',
    });

    expect(result.warnings).toEqual([]);
    expect(result.posts.map((post) => post.externalId)).toEqual([String(pin['id'])]);
  });

  it('warns once and returns no records for malformed detail shapes', () => {
    for (const body of [
      { resource_response: { data: { pins: 'not-an-array' } } },
      { resource_response: { data: { title: 'no pin markers' } } },
      { resource_response: { data: [] } },
    ]) {
      const result = normalizeDetail(body);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/resource_response\.data\.results/);
      expect(result.warnings[0]).toMatch(/response shape is unknown/);
    }
  });

  it('drops malformed detail pins but keeps valid siblings', () => {
    const validPin = {
      id: 'pin-42',
      title: 'Ceramic mug',
      description: 'A handmade mug',
      images: { orig: { url: 'https://example.invalid/mug.jpg' } },
    };

    for (const [body, warning] of [
      [{ resource_response: { data: { node_id: 'id:only-node' } } }, /no usable pin id/],
      [{ resource_response: { data: { pins: [null] } } }, /not an object/],
      [{ resource_response: { data: { pins: [{ id: '' }] } } }, /no usable pin id/],
      [
        { resource_response: { data: { id: '../escape', node_id: 'id:node' } } },
        /no usable pin id/,
      ],
    ] as const) {
      const result = normalizeDetail(body);

      expect(result.posts).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/Pinterest/);
      expect(result.warnings[0]).toMatch(warning);
    }

    const mixed = normalizeDetail(
      { resource_response: { data: { pins: [null, validPin] } } },
      new URL('https://www.pinterest.com/pin/pin-42/'),
    );
    expect(mixed.posts).toHaveLength(1);
    expect(mixed.posts[0]?.externalId).toBe('pin-42');
    expect(mixed.warnings).toHaveLength(1);
  });

  it('bounds warnings when an embedded snapshot carries many malformed pins', () => {
    const body = {
      resource_response: {
        data: {
          pins: Array.from({ length: 40 }, () => ({ description: 'missing id' })),
        },
      },
    };

    const result = normalizeDetail(body);

    expect(result.posts).toEqual([]);
    expect(result.warnings.length).toBeLessThanOrEqual(21);
    expect(result.warnings[result.warnings.length - 1]).toMatch(/omitted/);
  });
});

describe('Pinterest comments fixture replay', () => {
  it('maps every captured top-level comment to the pin in the page URL', async () => {
    const [detailBody, commentsBody] = await Promise.all([
      loadDetailCommentPin(),
      loadCommentsFixture(),
    ]);
    const pin = detailPin(detailBody);
    const pageUrl = pinPageUrl(pin);
    const captured = commentsBody.resource_response.data;
    const detailResult = normalizeDetail(detailBody, pageUrl);
    const postExternalId = detailResult.posts[0]?.externalId;
    const result = normalizeComments(commentsBody, pageUrl);

    expect(postExternalId).toBe(String(pin['id']));
    expect(result.posts).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.comments).toHaveLength(captured.length);
    expect(result.comments).toHaveLength(FIXTURE_COMMENT_COUNT);

    for (const [index, raw] of captured.entries()) {
      const comment = result.comments[index];
      expect(comment).toBeDefined();
      if (comment === undefined) {
        continue;
      }

      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.platform).toBe('pinterest');
      expect(comment.postExternalId).toBe(postExternalId);
      expect(comment.externalId).toBe(String(raw['id']));
      expect(comment.text).toBe(String(raw['text']).trim());
      expect(comment).not.toHaveProperty('parentExternalId');
      expect(comment.publishedAt).toBeUndefined();

      const user = asRecord(raw['user']);
      expect(comment.author).toEqual({
        externalId: String(user['id']),
        handle: String(user['username']),
        displayName: String(user['full_name']),
        ...(typeof user['image_medium_url'] === 'string'
          ? { avatarUrl: user['image_medium_url'] }
          : {}),
      });

      const reactionCounts = asRecord(raw['reaction_counts']);
      const likeCount = reactionCounts['1'];
      if (typeof likeCount === 'number') {
        expect(comment.metrics).toEqual({ likeCount });
      } else {
        expect(comment.metrics).toBeUndefined();
      }

      expect(comment.provenance).toEqual({
        accessMethod: 'user-assisted',
        provider: 'chrome-extension',
        sourceUrl: pageUrl.href,
        capturedAt: CAPTURED_AT,
      });
    }
  });

  it('joins comments to the page pin id even when the page is a related pin', async () => {
    const body = await loadCommentsFixture();
    const pageUrl = new URL('https://www.pinterest.com/pin/2814818510119190/');
    const result = normalizeComments(body, pageUrl);

    expect(result.warnings).toEqual([]);
    expect(result.comments).toHaveLength(FIXTURE_COMMENT_COUNT);
    for (const comment of result.comments) {
      expect(comment.postExternalId).toBe('2814818510119190');
    }
  });

  it('maps the captured detail comment counter from the same pin fixture', async () => {
    const body = await loadDetailCommentPin();
    const pin = detailPin(body);
    const result = normalizeDetail(body, pinPageUrl(pin));

    expect(result.warnings).toEqual([]);
    expect(result.comments).toEqual([]);
    expect(result.posts).toHaveLength(1);
    expect(result.posts[0]?.metrics).toEqual({
      likeCount: 214,
      commentCount: 12,
      saveCount: 7498,
    });
  });

  it('accepts an object map of comments', async () => {
    const [detailBody, commentsBody] = await Promise.all([
      loadDetailCommentPin(),
      loadCommentsFixture(),
    ]);
    const pin = detailPin(detailBody);
    const captured = commentsBody.resource_response.data.slice(0, 3);
    const mapped = Object.fromEntries(
      captured.map((comment) => [String(comment['node_id']), comment]),
    );
    const result = normalizeComments({ resource_response: { data: mapped } }, pinPageUrl(pin));

    expect(result.posts).toEqual([]);
    expect(result.warnings).toEqual([]);
    expect(result.comments.map((comment) => comment.externalId)).toEqual(
      captured.map((comment) => String(comment['id'])),
    );
    for (const comment of result.comments) {
      expect(comment.postExternalId).toBe(String(pin['id']));
    }
  });

  it('warns and returns no comments without a pin id in the page URL', async () => {
    const body = await loadCommentsFixture();
    const pageUrls = [
      new URL('https://www.pinterest.com/search/pins/?q=mug'),
      new URL('https://www.pinterest.com/'),
      new URL('https://www.pinterest.com/pin/'),
    ];

    for (const pageUrl of pageUrls) {
      const result = normalizeComments(body, pageUrl);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/no safe \/pin\/<id>\/ path/);
    }
  });

  it('skips malformed comments but keeps valid siblings', () => {
    const pageUrl = new URL('https://www.pinterest.com/pin/2814818510119190/');
    const user = {
      id: 'comment-user',
      username: 'name:commenter',
      full_name: 'name:Commenter',
    };
    const body = {
      resource_response: {
        data: [
          null,
          { id: 'comment-no-text', text: '   ', user },
          { id: '../escape', text: 'unsafe id', user },
          {
            id: 'comment-valid',
            text: 'A real comment',
            user,
            created_at: '2025-05-01T12:00:00.000Z',
            reaction_counts: { '1': 9 },
          },
          { node_id: 'id:fallback-comment', text: 'Fallback id', user },
          { id: 'comment-no-likes', text: 'No numeric bucket', user, reaction_counts: {} },
          {
            id: 'comment-negative-likes',
            text: 'Negative bucket',
            user,
            reaction_counts: { '1': -1 },
          },
        ],
      },
    };

    const result = normalizeComments(body, pageUrl);

    expect(result.posts).toEqual([]);
    expect(result.warnings).toHaveLength(3);
    expect(result.warnings[0]).toMatch(/not an object/);
    expect(result.warnings[1]).toMatch(/no usable text/);
    expect(result.warnings[2]).toMatch(/no usable comment id/);

    expect(result.comments.map((comment) => comment.externalId)).toEqual([
      'comment-valid',
      'id:fallback-comment',
      'comment-no-likes',
      'comment-negative-likes',
    ]);
    for (const comment of result.comments) {
      expect(SocialCaptureCommentSchema.safeParse(comment).success).toBe(true);
      expect(comment.postExternalId).toBe('2814818510119190');
      expect(comment.parentExternalId).toBeUndefined();
      expect(comment.author).toEqual({
        externalId: 'comment-user',
        handle: 'name:commenter',
        displayName: 'name:Commenter',
      });
    }

    expect(result.comments[0]?.publishedAt).toBe('2025-05-01T12:00:00.000Z');
    expect(result.comments[0]?.metrics).toEqual({ likeCount: 9 });
    expect(result.comments[1]?.metrics).toBeUndefined();
    expect(result.comments[2]?.metrics).toBeUndefined();
    expect(result.comments[3]?.metrics).toBeUndefined();
  });

  it('warns and never throws for malformed comment containers', () => {
    const pageUrl = new URL('https://www.pinterest.com/pin/2814818510119190/');
    const bodies: readonly unknown[] = [
      null,
      {},
      { resource_response: {} },
      { resource_response: { data: null } },
      { resource_response: { data: 'not-an-array-or-map' } },
      { resource_response: { data: 42 } },
    ];

    for (const body of bodies) {
      expect(() => normalizeComments(body, pageUrl)).not.toThrow();
      const result = normalizeComments(body, pageUrl);

      expect(result.posts).toEqual([]);
      expect(result.comments).toEqual([]);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0]).toMatch(/resource_response\.data/);
      expect(result.warnings[0]).toMatch(/response shape is unknown/);
    }
  });

  it('bounds warnings when the response carries many malformed comments', () => {
    const pageUrl = new URL('https://www.pinterest.com/pin/2814818510119190/');
    const body = {
      resource_response: {
        data: Array.from({ length: 40 }, () => ({ text: 'missing id' })),
      },
    };

    const result = normalizeComments(body, pageUrl);

    expect(result.comments).toEqual([]);
    expect(result.warnings.length).toBeLessThanOrEqual(21);
    expect(result.warnings[result.warnings.length - 1]).toMatch(/omitted/);
  });
});
