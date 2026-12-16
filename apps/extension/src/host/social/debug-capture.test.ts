import { describe, expect, it } from 'vitest';

import {
  buildSocialDebugExport,
  isSocialDebugCaptureEnabled,
  isSocialDebugExportRequest,
  isSocialDebugExportResponse,
  isSocialDebugStatusRequest,
  isSocialDebugStatusResponse,
  measureJsonBytes,
  measureTextBytes,
  SOCIAL_DEBUG_EXPORT_REQUEST,
  SOCIAL_DEBUG_MAX_BODY_BYTES,
  SOCIAL_DEBUG_MAX_CAPTURED_AT_LENGTH,
  SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH,
  SOCIAL_DEBUG_MAX_ENTRIES,
  SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH,
  SOCIAL_DEBUG_MAX_URL_LENGTH,
  SOCIAL_DEBUG_STATUS_REQUEST,
  SocialDebugBuffer,
} from './debug-capture.ts';

const CAPTURED_AT = '2026-12-12T01:02:03.000Z';
const PAGE_URL = 'https://www.reddit.com/r/mugs/';
const RESPONSE_URL = 'https://www.reddit.com/svc/shreddit/search?q=mug';
const CONTENT_TYPE = 'application/json';

function metadataBytes(
  values: {
    url?: string;
    contentType?: string;
    pageUrl?: string;
    capturedAt?: string;
  } = {},
): number {
  return (
    measureTextBytes(values.url ?? RESPONSE_URL) +
    measureTextBytes(values.contentType ?? CONTENT_TYPE) +
    measureTextBytes(values.pageUrl ?? PAGE_URL) +
    measureTextBytes(values.capturedAt ?? CAPTURED_AT)
  );
}

function entryBytes(bodyBytes: number, metadata = metadataBytes()): number {
  return bodyBytes + metadata;
}

function observation(overrides: Record<string, unknown> = {}) {
  return {
    url: new URL('https://www.reddit.com/svc/shreddit/search?q=mug'),
    status: 200,
    contentType: 'application/json',
    body: { data: { children: [] } },
    pageUrl: PAGE_URL,
    capturedAt: CAPTURED_AT,
    ...overrides,
  };
}

describe('SocialDebugBuffer limits', () => {
  it('stores only the hook fields and reports count/bytes', () => {
    const buffer = new SocialDebugBuffer();
    expect(buffer.record(observation())).toBe(true);

    const [entry] = buffer.snapshot();
    expect(entry).toEqual({
      url: 'https://www.reddit.com/svc/shreddit/search?q=mug',
      status: 200,
      contentType: 'application/json',
      body: { data: { children: [] } },
      pageUrl: PAGE_URL,
      capturedAt: CAPTURED_AT,
    });
    expect(buffer.count).toBe(1);
    expect(buffer.bytes).toBe(entryBytes(measureJsonBytes({ data: { children: [] } }) ?? 0));
    expect(buffer.dropped).toBe(0);
  });

  it('keeps at most the configured number of entries and counts evictions', () => {
    const buffer = new SocialDebugBuffer({ maxEntries: 2, measureBodyBytes: () => 1 });
    buffer.record(observation({ body: 1 }));
    buffer.record(observation({ body: 2 }));
    buffer.record(observation({ body: 3 }));

    expect(buffer.count).toBe(2);
    expect(buffer.snapshot().map((entry) => entry.body)).toEqual([2, 3]);
    expect(buffer.dropped).toBe(1);
    expect(buffer.bytes).toBe(entryBytes(1) + entryBytes(1));
    expect(SOCIAL_DEBUG_MAX_ENTRIES).toBe(50);
  });

  it('drops a body over the per-body cap without changing the buffer', () => {
    const buffer = new SocialDebugBuffer({ maxBodyBytes: 5, measureBodyBytes: () => 6 });
    expect(buffer.record(observation())).toBe(false);
    expect(buffer.count).toBe(0);
    expect(buffer.bytes).toBe(0);
    expect(buffer.dropped).toBe(1);
    expect(SOCIAL_DEBUG_MAX_BODY_BYTES).toBe(4 * 1024 * 1024);
  });

  it('evicts oldest entries until a new entry fits the total cap', () => {
    const shortMetadata = {
      url: 'https://x.test/a',
      contentType: 'json',
      pageUrl: 'https://x.test',
      capturedAt: '2026-12-12T00:00:00Z',
    };
    const single = entryBytes(1, metadataBytes(shortMetadata));
    const buffer = new SocialDebugBuffer({
      maxEntries: 10,
      maxBodyBytes: 10,
      maxTotalBytes: single * 2,
      measureBodyBytes: () => 1,
    });
    buffer.record(observation({ ...shortMetadata, body: 1 }));
    buffer.record(observation({ ...shortMetadata, body: 2 }));
    buffer.record(observation({ ...shortMetadata, body: 3 }));
    expect(buffer.snapshot().map((entry) => entry.body)).toEqual([2, 3]);
    expect(buffer.bytes).toBe(single * 2);
    expect(buffer.dropped).toBe(1);

    buffer.record(observation({ ...shortMetadata, body: 4 }));
    expect(buffer.snapshot().map((entry) => entry.body)).toEqual([3, 4]);
    expect(buffer.bytes).toBe(single * 2);
    expect(buffer.dropped).toBe(2);
  });

  it('rejects a response URL over the metadata cap', () => {
    const buffer = new SocialDebugBuffer();
    const oversizedUrl = 'https://www.reddit.com/' + 'a'.repeat(SOCIAL_DEBUG_MAX_URL_LENGTH);

    expect(buffer.record(observation({ url: oversizedUrl }))).toBe(false);
    expect(buffer.count).toBe(0);
    expect(buffer.bytes).toBe(0);
    expect(buffer.dropped).toBe(1);
  });

  it('truncates long metadata and charges its UTF-8 bytes to the budget', () => {
    const buffer = new SocialDebugBuffer();
    const body = { ok: true };
    const bodyBytes = measureJsonBytes(body) ?? 0;
    const contentType = 'application/json; ' + 'x'.repeat(1_000);
    const pageUrl = 'https://www.reddit.com/' + 'p'.repeat(3_000);
    expect(SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH).toBe(200);
    expect(SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH).toBe(2_048);
    expect(SOCIAL_DEBUG_MAX_CAPTURED_AT_LENGTH).toBe(64);

    expect(buffer.record(observation({ body, contentType, pageUrl }))).toBe(true);

    const [entry] = buffer.snapshot();
    expect(entry?.contentType).toHaveLength(SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH);
    expect(entry?.pageUrl).toHaveLength(SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH);
    expect(buffer.bytes).toBe(
      entryBytes(
        bodyBytes,
        metadataBytes({
          contentType: contentType.slice(0, SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH),
          pageUrl: pageUrl.slice(0, SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH),
        }),
      ),
    );
    expect(buffer.bytes).toBeLessThan(
      entryBytes(bodyBytes, metadataBytes({ contentType, pageUrl })),
    );
  });

  it('rejects an entry whose metadata alone exceeds the total budget', () => {
    const buffer = new SocialDebugBuffer({
      maxTotalBytes: 100,
      maxBodyBytes: 100,
    });
    expect(buffer.record(observation({ body: { a: 1 } }))).toBe(false);
    expect(buffer.count).toBe(0);
    expect(buffer.dropped).toBe(1);
  });

  it('re-bounds a mutated body on snapshot', () => {
    const body: Record<string, unknown> = { value: 'ok' };
    const buffer = new SocialDebugBuffer();
    expect(buffer.record(observation({ body }))).toBe(true);

    body['value'] = 'x'.repeat(SOCIAL_DEBUG_MAX_BODY_BYTES + 10);
    expect(buffer.snapshot()).toEqual([]);
    expect(buffer.count).toBe(0);
    expect(buffer.bytes).toBe(0);
    expect(buffer.dropped).toBe(1);
  });

  it('drops unserializable bodies instead of storing them', () => {
    const circular: Record<string, unknown> = {};
    circular['self'] = circular;
    const buffer = new SocialDebugBuffer();
    expect(buffer.record(observation({ body: circular }))).toBe(false);
    expect(buffer.record(observation({ body: undefined }))).toBe(false);
    expect(buffer.count).toBe(0);
    expect(buffer.dropped).toBe(2);
  });

  it('clears entries, bytes and the dropped counter', () => {
    const buffer = new SocialDebugBuffer({ maxEntries: 1, measureBodyBytes: () => 1 });
    buffer.record(observation());
    buffer.record(observation());
    expect(buffer.count).toBe(1);
    expect(buffer.dropped).toBe(1);

    buffer.clear();
    expect(buffer.count).toBe(0);
    expect(buffer.bytes).toBe(0);
    expect(buffer.dropped).toBe(0);
    expect(buffer.snapshot()).toEqual([]);
  });
});

describe('social debug export shape', () => {
  it('builds the download payload from a snapshot without exposing buffer state', () => {
    const buffer = new SocialDebugBuffer({ maxEntries: 1, measureBodyBytes: () => 1 });
    buffer.record(observation({ body: { keep: true } }));
    buffer.record(observation({ body: { evicted: true } }));

    const responses = buffer.snapshot();
    const exported = buildSocialDebugExport({
      platform: 'reddit',
      pageUrl: PAGE_URL,
      capturedAt: CAPTURED_AT,
      responses,
      dropped: buffer.dropped,
    });

    expect(exported).toEqual({
      platform: 'reddit',
      pageUrl: PAGE_URL,
      capturedAt: CAPTURED_AT,
      responses: [
        {
          url: 'https://www.reddit.com/svc/shreddit/search?q=mug',
          status: 200,
          contentType: 'application/json',
          body: { evicted: true },
          pageUrl: PAGE_URL,
          capturedAt: CAPTURED_AT,
        },
      ],
      dropped: 1,
    });

    responses[0]!.body = { mutated: true };
    expect(buffer.snapshot()[0]?.body).toEqual({ evicted: true });
  });

  it('re-bounds edited responses and bodies in the export builder', () => {
    const contentType = 'application/json; ' + 'c'.repeat(1_000);
    const pageUrl = 'https://www.reddit.com/' + 'p'.repeat(3_000);
    const exported = buildSocialDebugExport({
      platform: 'reddit',
      pageUrl: PAGE_URL,
      capturedAt: CAPTURED_AT,
      responses: [
        {
          url: RESPONSE_URL,
          status: 200,
          contentType,
          body: { ok: true },
          pageUrl,
          capturedAt: CAPTURED_AT,
        },
      ],
      dropped: 5,
    });

    expect(exported.responses[0]?.contentType).toHaveLength(SOCIAL_DEBUG_MAX_CONTENT_TYPE_LENGTH);
    expect(exported.responses[0]?.pageUrl).toHaveLength(SOCIAL_DEBUG_MAX_PAGE_URL_LENGTH);
    expect(exported.dropped).toBe(5);

    const oversized = buildSocialDebugExport({
      platform: 'reddit',
      pageUrl: PAGE_URL,
      capturedAt: CAPTURED_AT,
      responses: [
        {
          url: RESPONSE_URL,
          status: 200,
          contentType: CONTENT_TYPE,
          body: 'x'.repeat(SOCIAL_DEBUG_MAX_BODY_BYTES),
          pageUrl: PAGE_URL,
          capturedAt: CAPTURED_AT,
        },
      ],
      dropped: 5,
    });
    expect(oversized.responses).toEqual([]);
    expect(oversized.dropped).toBe(6);
  });

  it('validates debug request, response and flag shapes', () => {
    expect(isSocialDebugStatusRequest({ type: SOCIAL_DEBUG_STATUS_REQUEST })).toBe(true);
    expect(isSocialDebugStatusRequest({ type: SOCIAL_DEBUG_EXPORT_REQUEST })).toBe(false);
    expect(isSocialDebugExportRequest({ type: SOCIAL_DEBUG_EXPORT_REQUEST })).toBe(true);
    expect(isSocialDebugExportRequest(null)).toBe(false);

    expect(
      isSocialDebugStatusResponse({ ok: true, enabled: true, count: 2, bytes: 10, dropped: 0 }),
    ).toBe(true);
    expect(isSocialDebugStatusResponse({ ok: true, enabled: true, count: -1 })).toBe(false);
    expect(isSocialDebugStatusResponse({ ok: false, code: 'NO_PAGE', error: 'nope' })).toBe(false);

    expect(
      isSocialDebugExportResponse({
        ok: true,
        platform: 'reddit',
        pageUrl: PAGE_URL,
        capturedAt: CAPTURED_AT,
        responses: [],
        dropped: 0,
      }),
    ).toBe(true);
    expect(
      isSocialDebugExportResponse({
        ok: true,
        platform: 'reddit',
        pageUrl: PAGE_URL,
        capturedAt: CAPTURED_AT,
        responses: [{ url: 'not-a-record' }],
        dropped: 0,
      }),
    ).toBe(false);

    expect(isSocialDebugCaptureEnabled(true)).toBe(true);
    expect(isSocialDebugCaptureEnabled('true')).toBe(false);
    expect(isSocialDebugCaptureEnabled(1)).toBe(false);
  });
});
