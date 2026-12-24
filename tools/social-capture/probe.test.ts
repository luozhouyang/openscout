// @vitest-environment node
import type {
  SocialCaptureComment,
  SocialCaptureRecord,
  SocialNormalizeInput,
} from '@openscout/contracts';
import type { Response } from 'playwright';
import { describe, expect, it } from 'vitest';

import type { SocialPlatformAdapter } from '@openscout/contracts';
import {
  buildCoverage,
  buildProbeReport,
  dedupeComments,
  dedupePosts,
  detectBlocked,
  emptyResponseCounters,
  formatProbeReport,
  inspectResponse,
  isProbeReadable,
  MAX_PROBE_RESPONSE_BYTES,
  normalizeCapturedResponses,
  parseProbeArgs,
  postHasField,
  scrollJitterMs,
  serializeProbeReport,
  sortEndpointCounts,
  validateProbeTarget,
  type CapturedProbeResponse,
  type ProbeReportInput,
} from './probe.ts';

const CAPTURED_AT = '2026-12-12T05:32:18.520Z';

function captureRecord(overrides: Partial<SocialCaptureRecord> = {}): SocialCaptureRecord {
  const record: SocialCaptureRecord = {
    schemaVersion: 1,
    captureId: 'social-capture:youtube:video-1',
    platform: 'youtube',
    externalId: 'video-1',
    kind: 'video',
    url: 'https://www.youtube.com/watch?v=video-1',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
      capturedAt: CAPTURED_AT,
    },
  };
  return { ...record, ...overrides };
}

function captureComment(overrides: Partial<SocialCaptureComment> = {}): SocialCaptureComment {
  const comment: SocialCaptureComment = {
    schemaVersion: 1,
    captureId: 'social-capture:youtube:comment-1',
    platform: 'youtube',
    postExternalId: 'video-1',
    externalId: 'comment-1',
    text: 'Nice mug.',
    provenance: {
      accessMethod: 'user-assisted',
      provider: 'chrome-extension',
      sourceUrl: 'https://www.youtube.com/watch?v=video-1',
      capturedAt: CAPTURED_AT,
    },
  };
  return { ...comment, ...overrides };
}

function stubAdapter(overrides: Partial<SocialPlatformAdapter> = {}): SocialPlatformAdapter {
  const adapter: SocialPlatformAdapter = {
    platform: 'pinterest',
    version: 'test',
    capabilities: { search: true, detail: false, comments: false },
    matchesPage: () => 'search',
    buildSearchUrl: () => undefined,
    matchesResponse: () => false,
    normalize: () => ({ posts: [], comments: [], warnings: [] }),
  };
  return { ...adapter, ...overrides };
}

function fakeResponse(options: {
  url: string;
  resourceType?: string;
  headers?: Record<string, string>;
  body: () => Promise<Buffer>;
}): { response: Response; bodyCalls: () => number } {
  let calls = 0;
  const response = {
    url: () => options.url,
    request: () => ({ resourceType: () => options.resourceType ?? 'fetch' }),
    headers: () => options.headers ?? {},
    body: async () => {
      calls += 1;
      return options.body();
    },
  } as unknown as Response;
  return { response, bodyCalls: () => calls };
}

const FULL_RECORD = captureRecord({
  title: 'Ceramic mug review',
  text: 'A durable mug.',
  author: { externalId: 'channel-1', displayName: 'Potter' },
  publishedAt: '2026-12-01T00:00:00.000Z',
  metrics: { viewCount: 100, likeCount: 4 },
  media: [{ type: 'thumbnail', url: 'https://i.ytimg.com/vi/video-1/hq.jpg' }],
  productLinks: ['https://example.com/mug'],
});

const BASE_REPORT_INPUT: ProbeReportInput = {
  platform: 'youtube',
  requestedUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
  finalUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
  startedAt: '2026-12-12T05:32:18.520Z',
  finishedAt: '2026-12-12T05:32:30.000Z',
  scrollSteps: 2,
  readable: true,
  pageKind: 'search',
  pageTitle: 'ceramic mug - YouTube',
  documentStatus: 200,
  adapter: {
    platform: 'youtube',
    version: '1',
    capabilities: { search: true, detail: false, comments: false },
  },
  responses: {
    seen: 12,
    matched: 2,
    parsed: 2,
    skippedNonJson: 0,
    skippedInvalidJson: 0,
    skippedOversized: 0,
    skippedLimit: 0,
    skippedFailed: 0,
  },
  matchedEndpoints: { '/youtubei/v1/search': 2 },
  posts: [],
  comments: [],
  warnings: [],
};

describe('parseProbeArgs', () => {
  it('applies the default scroll and keeps a validated URL', () => {
    expect(
      parseProbeArgs([
        '--platform',
        'youtube',
        '--url',
        'https://www.youtube.com/results?search_query=ceramic+mug',
      ]),
    ).toEqual({
      platform: 'youtube',
      url: 'https://www.youtube.com/results?search_query=ceramic+mug',
      scroll: 2,
    });
  });

  it('accepts --name=value, explicit scroll and an output path', () => {
    expect(
      parseProbeArgs([
        '--platform=tiktok',
        '--url=https://www.tiktok.com/search?q=ceramic+mug',
        '--scroll=4',
        '--out=reports/probe.json',
      ]),
    ).toEqual({
      platform: 'tiktok',
      url: 'https://www.tiktok.com/search?q=ceramic+mug',
      scroll: 4,
      out: 'reports/probe.json',
    });
  });

  it('allows zero scroll steps and the maximum', () => {
    expect(
      parseProbeArgs([
        '--platform',
        'pinterest',
        '--url',
        'https://www.pinterest.com/search/pins/?q=ceramic+mug',
        '--scroll',
        '0',
      ]).scroll,
    ).toBe(0);
    expect(
      parseProbeArgs([
        '--platform',
        'x',
        '--url',
        'https://x.com/search?q=ceramic%20mug&f=live',
        '--scroll',
        '6',
      ]).scroll,
    ).toBe(6);
  });

  it('rejects missing, duplicate and unknown arguments', () => {
    expect(() => parseProbeArgs(['--url', 'https://x.com/search?q=mug'])).toThrow(
      /--platform is required/,
    );
    expect(() => parseProbeArgs(['--platform', 'x'])).toThrow(/--url is required/);
    expect(() =>
      parseProbeArgs([
        '--platform',
        'x',
        '--platform',
        'youtube',
        '--url',
        'https://x.com/search?q=mug',
      ]),
    ).toThrow(/may be given only once/);
    expect(() => parseProbeArgs(['--platform', 'x', '--url', 'https://x.com', '--headed'])).toThrow(
      /unknown option: --headed/,
    );
    expect(() => parseProbeArgs(['https://x.com/search?q=mug'])).toThrow(/unexpected argument/);
    expect(() => parseProbeArgs(['--platform'])).toThrow(/--platform requires a value/);
    expect(() => parseProbeArgs(['--platform', 'x', '--url', '--out', 'report.json'])).toThrow(
      /--url requires a value/,
    );
  });

  it('rejects unsupported platforms and non-http URLs', () => {
    expect(() =>
      parseProbeArgs(['--platform', 'reddit', '--url', 'https://www.reddit.com/search/?q=mug']),
    ).toThrow(/unsupported platform: reddit/);
    expect(() =>
      parseProbeArgs(['--platform', 'instagram', '--url', 'https://www.instagram.com/explore/']),
    ).toThrow(/unsupported platform: instagram/);
    expect(() => parseProbeArgs(['--platform', 'x', '--url', 'not-a-url'])).toThrow(
      /must be an absolute http\(s\) URL/,
    );
    expect(() => parseProbeArgs(['--platform', 'x', '--url', 'ftp://x.com/search'])).toThrow(
      /must be http\(s\)/,
    );
  });

  it('rejects an invalid scroll and an empty output path', () => {
    for (const scroll of ['-1', '7', '2.5', 'abc', '']) {
      expect(() =>
        parseProbeArgs([
          '--platform',
          'x',
          '--url',
          'https://x.com/search?q=mug',
          `--scroll=${scroll}`,
        ]),
      ).toThrow(/--scroll must be an integer between 0 and 6/);
    }
    expect(() =>
      parseProbeArgs(['--platform', 'x', '--url', 'https://x.com/search?q=mug', '--out=']),
    ).toThrow(/--out must be a file path/);
  });
});

describe('validateProbeTarget', () => {
  it('accepts each adapter search and detail page', () => {
    expect(
      validateProbeTarget('youtube', 'https://www.youtube.com/results?search_query=ceramic+mug')
        .kind,
    ).toBe('search');
    expect(validateProbeTarget('youtube', 'https://www.youtube.com/watch?v=video-1').kind).toBe(
      'detail',
    );
    expect(validateProbeTarget('tiktok', 'https://www.tiktok.com/search?q=ceramic+mug').kind).toBe(
      'search',
    );
    expect(
      validateProbeTarget('pinterest', 'https://www.pinterest.com/search/pins/?q=ceramic+mug').kind,
    ).toBe('search');
    expect(validateProbeTarget('pinterest', 'https://www.pinterest.com/pin/123/').kind).toBe(
      'detail',
    );
    expect(validateProbeTarget('x', 'https://x.com/search?q=ceramic%20mug&f=live').kind).toBe(
      'search',
    );
    expect(validateProbeTarget('x', 'https://x.com/potter/status/123').kind).toBe('detail');
  });

  it('rejects a foreign or unknown page instead of opening it', () => {
    expect(() => validateProbeTarget('youtube', 'https://vimeo.com/results')).toThrow(
      /not a youtube search or detail page/,
    );
    expect(() => validateProbeTarget('youtube', 'https://www.youtube.com/feed/trending')).toThrow(
      /not a youtube search or detail page/,
    );
    expect(() => validateProbeTarget('tiktok', 'https://x.com/search?q=mug')).toThrow(
      /not a tiktok search or detail page/,
    );
  });
});

describe('scrollJitterMs', () => {
  it('stays within the 2-5 second window and handles bad samples', () => {
    expect(scrollJitterMs(() => 0)).toBe(2_000);
    expect(scrollJitterMs(() => 1)).toBe(5_000);
    expect(scrollJitterMs(() => 0.5)).toBe(3_500);
    expect(scrollJitterMs(() => Number.NaN)).toBe(2_000);
  });
});

describe('isProbeReadable', () => {
  it('treats a normal https page with DOM signals as readable', () => {
    expect(
      isProbeReadable({
        finalUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
        pageSignalsRead: true,
        responsesSeen: 0,
      }),
    ).toBe(true);
  });

  it('treats a normal page with a main-document response as readable', () => {
    expect(
      isProbeReadable({
        finalUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
        pageSignalsRead: false,
        responsesSeen: 0,
        mainDocumentStatus: 200,
      }),
    ).toBe(true);
  });

  it('treats a chrome-error final URL with no main-document response as unreadable', () => {
    expect(
      isProbeReadable({
        finalUrl: 'chrome-error://chromewebdata/',
        pageSignalsRead: true,
        responsesSeen: 0,
      }),
    ).toBe(false);
  });

  it('treats about:blank and an empty final URL as unreadable', () => {
    expect(
      isProbeReadable({ finalUrl: 'about:blank', pageSignalsRead: true, responsesSeen: 0 }),
    ).toBe(false);
    expect(isProbeReadable({ finalUrl: '  ', pageSignalsRead: true, responsesSeen: 0 })).toBe(
      false,
    );
  });

  it('ignores a status 0 and accepts a real 4xx main document', () => {
    expect(
      isProbeReadable({
        finalUrl: 'chrome-error://chromewebdata/',
        pageSignalsRead: true,
        responsesSeen: 0,
        mainDocumentStatus: 0,
      }),
    ).toBe(false);
    expect(
      isProbeReadable({
        finalUrl: 'https://x.com/search?q=ceramic%20mug&f=live',
        pageSignalsRead: true,
        responsesSeen: 1,
        mainDocumentStatus: 403,
      }),
    ).toBe(true);
  });

  it('reports a normal URL with no DOM signals and no response events as unreadable', () => {
    expect(
      isProbeReadable({
        finalUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
        pageSignalsRead: false,
        responsesSeen: 0,
      }),
    ).toBe(false);
  });
});

describe('coverage', () => {
  it('reports every field against the full post set', () => {
    const posts = [
      FULL_RECORD,
      captureRecord({ externalId: 'video-2', text: 'Only text' }),
      captureRecord({ externalId: 'video-3', metrics: { likeCount: 0 } }),
    ];
    const coverage = buildCoverage(posts);

    expect(coverage.title).toEqual({ count: 1, total: 3, ratio: 1 / 3 });
    expect(coverage.text).toEqual({ count: 2, total: 3, ratio: 2 / 3 });
    expect(coverage.author).toEqual({ count: 1, total: 3, ratio: 1 / 3 });
    expect(coverage.metrics).toEqual({ count: 2, total: 3, ratio: 2 / 3 });
    expect(coverage.media).toEqual({ count: 1, total: 3, ratio: 1 / 3 });
    expect(coverage.publishedAt).toEqual({ count: 1, total: 3, ratio: 1 / 3 });
    expect(coverage.productLinks).toEqual({ count: 1, total: 3, ratio: 1 / 3 });
  });

  it('does not treat empty arrays, empty strings or empty metrics as coverage', () => {
    const sparse = captureRecord({
      title: '   ',
      text: '',
      metrics: {},
      media: [],
      productLinks: [],
    });

    for (const field of [
      'title',
      'text',
      'author',
      'metrics',
      'media',
      'publishedAt',
      'productLinks',
    ] as const) {
      expect(postHasField(sparse, field)).toBe(false);
    }
    expect(buildCoverage([]).title).toEqual({ count: 0, total: 0, ratio: 0 });
  });
});

describe('dedupe', () => {
  it('keeps the first post per platform + externalId and counts duplicates', () => {
    const first = captureRecord({ title: 'first' });
    const duplicate = captureRecord({ title: 'second' });
    const otherPlatform = captureRecord({
      platform: 'tiktok',
      captureId: 'social-capture:tiktok:video-1',
      title: 'tiktok',
    });

    const result = dedupePosts([first, duplicate, otherPlatform, first]);

    expect(result.records).toEqual([first, otherPlatform]);
    expect(result.duplicates).toBe(2);
  });

  it('dedupes comments by platform + externalId', () => {
    const first = captureComment();
    const duplicate = captureComment({ text: 'Updated text.' });

    const result = dedupeComments([first, duplicate]);

    expect(result.records).toEqual([first]);
    expect(result.duplicates).toBe(1);
  });
});

describe('detectBlocked', () => {
  it('recognizes captcha challenges without bypassing them', () => {
    expect(
      detectBlocked({ finalUrl: 'https://www.tiktok.com/verify/captcha?redirect=search' }),
    ).toBe('captcha');
    expect(detectBlocked({ bodyText: 'Please verify you are human to continue.' })).toBe('captcha');
    expect(detectBlocked({ bodyText: 'We detected unusual traffic from your network.' })).toBe(
      'captcha',
    );
  });

  it('recognizes login walls from the URL or an explicit prompt', () => {
    expect(
      detectBlocked({ finalUrl: 'https://x.com/i/flow/login?redirect_after_login=%2Fsearch' }),
    ).toBe('login');
    expect(detectBlocked({ bodyText: 'Sign in to continue your search.' })).toBe('login');
    expect(detectBlocked({ title: 'Log in to continue' })).toBe('login');
  });

  it('reports unknown for a bare 401/403/429 or a generic block page', () => {
    expect(detectBlocked({ documentStatus: 403 })).toBe('unknown');
    expect(detectBlocked({ documentStatus: 429 })).toBe('unknown');
    expect(detectBlocked({ bodyText: 'Too many requests. Try again later.' })).toBe('unknown');
  });

  it('does not flag a normal page with a login link', () => {
    expect(
      detectBlocked({
        finalUrl: 'https://www.youtube.com/results?search_query=ceramic+mug',
        title: 'ceramic mug - YouTube',
        bodyText: 'Log in Sign up Ceramic Mug Review 12K views',
        documentStatus: 200,
      }),
    ).toBeUndefined();
  });
});

describe('normalizeCapturedResponses', () => {
  const pageUrl = new URL('https://www.pinterest.com/search/pins/?q=ceramic+mug');
  const responses: CapturedProbeResponse[] = [
    {
      url: new URL('https://www.pinterest.com/resource/BadResource/get/'),
      body: {},
      capturedAt: CAPTURED_AT,
    },
    {
      url: new URL('https://www.pinterest.com/resource/BaseSearchResource/get/'),
      body: {},
      capturedAt: CAPTURED_AT,
    },
  ];

  it('turns a throwing adapter into a warning and keeps other responses', () => {
    const adapter = stubAdapter({
      normalize: ({ url }) => {
        if (url.pathname === '/resource/BadResource/get/') {
          throw new Error('boom');
        }
        return { posts: [FULL_RECORD], comments: [], warnings: ['adapter warning'] };
      },
    });

    const result = normalizeCapturedResponses(adapter, responses, pageUrl);

    expect(result.posts).toEqual([FULL_RECORD]);
    expect(result.comments).toEqual([]);
    expect(result.warnings).toEqual([
      'Adapter normalize failed for /resource/BadResource/get/: boom',
      'adapter warning',
    ]);
  });

  it('forwards an embedded snapshot source to the adapter', () => {
    let seen: SocialNormalizeInput | undefined;
    const adapter = stubAdapter({
      normalize: (input) => {
        seen = input;
        return { posts: [FULL_RECORD], comments: [], warnings: [] };
      },
    });
    normalizeCapturedResponses(
      adapter,
      [
        {
          url: pageUrl,
          body: { contents: {} },
          capturedAt: CAPTURED_AT,
          source: 'embedded',
        },
      ],
      pageUrl,
    );

    expect(seen?.source).toBe('embedded');
    expect(seen?.url.href).toBe(pageUrl.href);
  });

  it('is deduped when the report is built from its output', () => {
    const adapter = stubAdapter({
      normalize: () => ({ posts: [FULL_RECORD], comments: [], warnings: [] }),
    });

    const normalized = normalizeCapturedResponses(adapter, responses, pageUrl);
    expect(normalized.posts).toHaveLength(2);

    const report = buildProbeReport({
      ...BASE_REPORT_INPUT,
      posts: normalized.posts,
      comments: normalized.comments,
    });

    expect(report.posts).toBe(1);
    expect(report.duplicatePosts).toBe(1);
  });
});

describe('inspectResponse response caps', () => {
  const adapter = stubAdapter({
    matchesResponse: (url) => url.pathname === '/resource/BaseSearchResource/get/',
  });
  const url = 'https://www.pinterest.com/resource/BaseSearchResource/get/?q=ceramic+mug';

  it('skips a declared content-length over 5 MiB without reading the body', async () => {
    const counters = emptyResponseCounters();
    const captured: CapturedProbeResponse[] = [];
    const fake = fakeResponse({
      url,
      headers: {
        'content-type': 'application/json',
        'content-length': String(MAX_PROBE_RESPONSE_BYTES + 1),
      },
      body: async () => Buffer.from('{}'),
    });

    await inspectResponse(fake.response, adapter, counters, new Map(), captured);

    expect(counters.matched).toBe(1);
    expect(counters.skippedOversized).toBe(1);
    expect(counters.parsed).toBe(0);
    expect(fake.bodyCalls()).toBe(0);
    expect(captured).toEqual([]);
  });

  it('skips a body over 5 MiB after reading it', async () => {
    const counters = emptyResponseCounters();
    const captured: CapturedProbeResponse[] = [];
    const fake = fakeResponse({
      url,
      headers: { 'content-type': 'application/json' },
      body: async () => Buffer.alloc(MAX_PROBE_RESPONSE_BYTES + 1, 0x20),
    });

    await inspectResponse(fake.response, adapter, counters, new Map(), captured);

    expect(counters.skippedOversized).toBe(1);
    expect(counters.parsed).toBe(0);
    expect(fake.bodyCalls()).toBe(1);
    expect(captured).toEqual([]);
  });

  it('parses a small matching JSON body', async () => {
    const counters = emptyResponseCounters();
    const endpoints = new Map<string, number>();
    const captured: CapturedProbeResponse[] = [];
    const fake = fakeResponse({
      url,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: async () => Buffer.from('{"resource_response":{"data":{"results":[]}}}'),
    });

    await inspectResponse(fake.response, adapter, counters, endpoints, captured);

    expect(counters.matched).toBe(1);
    expect(counters.parsed).toBe(1);
    expect(endpoints.get('/resource/BaseSearchResource/get/')).toBe(1);
    expect(captured).toHaveLength(1);
    expect(captured[0]?.body).toEqual({ resource_response: { data: { results: [] } } });
  });
});

describe('probe report', () => {
  it('builds counts, coverage, endpoints and warnings from raw output', () => {
    const report = buildProbeReport({
      ...BASE_REPORT_INPUT,
      posts: [FULL_RECORD, captureRecord({ externalId: 'video-2' }), FULL_RECORD],
      comments: [captureComment(), captureComment()],
      matchedEndpoints: {
        '/youtubei/v1/search': 2,
        '/youtubei/v1/next': 1,
        '/youtubei/v1/unused': 0,
      },
      warnings: ['  First warning.  ', 'Second warning.', 'First warning.', ''],
      pageTitle: '  ceramic mug - YouTube  ',
    });

    expect(report.posts).toBe(2);
    expect(report.comments).toBe(1);
    expect(report.duplicatePosts).toBe(1);
    expect(report.duplicateComments).toBe(1);
    expect(report.page).toEqual({
      kind: 'search',
      title: 'ceramic mug - YouTube',
      documentStatus: 200,
    });
    expect(report.matchedEndpoints).toEqual([
      { path: '/youtubei/v1/next', count: 1 },
      { path: '/youtubei/v1/search', count: 2 },
    ]);
    expect(report.warnings).toEqual(['First warning.', 'Second warning.']);
    expect(report.warningCount).toBe(3);
    expect(report.coverage.title).toEqual({ count: 1, total: 2, ratio: 0.5 });
    expect(report.blocked).toBeUndefined();
  });

  it('keeps zero captures as a valid report', () => {
    const report = buildProbeReport({
      ...BASE_REPORT_INPUT,
      blocked: 'login',
      warnings: ['Blocked (login); the probe did not attempt to bypass it.'],
    });

    expect(report.posts).toBe(0);
    expect(report.comments).toBe(0);
    expect(report.readable).toBe(true);
    expect(report.blocked).toBe('login');
    expect(report.warningCount).toBe(1);
    for (const summary of Object.values(report.coverage)) {
      expect(summary).toEqual({ count: 0, total: 0, ratio: 0 });
    }
  });

  it('keeps readable: false and exits non-zero when neither DOM nor responses were seen', () => {
    const report = buildProbeReport({
      ...BASE_REPORT_INPUT,
      readable: false,
      warnings: ['Navigation failed: net::ERR_TIMED_OUT'],
    });

    expect(report.readable).toBe(false);
    expect(formatProbeReport(report)).toContain('readable: no');
  });

  it('sorts only positive endpoint counts', () => {
    expect(sortEndpointCounts({ '/b': 2, '/a': 1, '/zero': 0, '/bad': 1.5 })).toEqual([
      { path: '/a', count: 1 },
      { path: '/b', count: 2 },
    ]);
  });

  it('serializes deterministically as parseable JSON with a trailing newline', () => {
    const report = buildProbeReport({
      ...BASE_REPORT_INPUT,
      posts: [FULL_RECORD],
      comments: [captureComment()],
    });

    const serialized = serializeProbeReport(report);

    expect(serialized.endsWith('\n')).toBe(true);
    expect(JSON.parse(serialized)).toEqual(report);
    expect(serializeProbeReport(report)).toBe(serialized);
    expect(formatProbeReport(report)).toContain('social-capture probe: youtube');
    expect(formatProbeReport(report)).toContain('readable: yes');
    expect(formatProbeReport(report)).toContain('posts: 1 (0 duplicate)');
    expect(formatProbeReport(report)).toContain('blocked: none');
  });
});
