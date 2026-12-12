// @vitest-environment node
import type { ListingDetail, NormalizedListing } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_LOGIN_TIMEOUT_MS,
  DEFAULT_PROFILE_DIR,
  DEFAULT_SCROLL_STEPS,
  MAX_LOGIN_TIMEOUT_MS,
  MAX_SCROLL_STEPS,
  aggregateWarnings,
  blockedKindFromError,
  buildCoverage,
  buildProbeReport,
  composeLoginTimeoutMessage,
  detectBlocked,
  formatProbeReport,
  isProbeReadable,
  itemHasField,
  parseLoginTimeoutMs,
  parseProbeArgs,
  redactReportText,
  redactReportUrl,
  resolveLoginWait,
  resolveReportedPageType,
  samePlatformHost,
  scrollJitterMs,
  shouldSkipHydration,
  searchUrl,
  serializeProbeReport,
  validateProbeTarget,
  type ProbeItem,
  type ProbeReportInput,
} from './probe.ts';

const SEARCH_URL = 'https://www.etsy.com/search?q=ceramic+mug';
const LISTING_URL = 'https://www.etsy.com/listing/1234567890/ceramic-mug';
const TEMU_SEARCH_URL = 'https://www.temu.com/search_result.html?search_key=ceramic+mug';
const TEMU_LISTING_URL = 'https://www.temu.com/goods/601099500002.html';
const AMAZON_SEARCH_URL = 'https://www.amazon.com/s?k=ceramic+mug';
const AMAZON_LISTING_URL = 'https://www.amazon.com/dp/B0DCGLKZCQ';
const COLLECTED_AT = '2026-12-12T05:32:18.520Z';

function searchListing(overrides: Partial<NormalizedListing> = {}): NormalizedListing {
  return {
    platform: 'etsy',
    externalId: '1234567890',
    title: 'Speckled ceramic mug',
    url: LISTING_URL,
    price: { amount: 24, currency: 'USD' },
    rating: 4.8,
    reviewCount: 128,
    seller: { externalId: 'FernAndInkStudio', name: 'Fern & Ink Studio' },
    images: ['https://i.etsystatic.com/1234567890/r/il/abc/123/il_570xN.123.jpg'],
    attributes: {},
    source: {
      sourceUrl: SEARCH_URL,
      collectedAt: COLLECTED_AT,
      extractionMethod: 'dom-selector',
    },
    ...overrides,
  };
}

function listingDetail(overrides: Partial<ListingDetail> = {}): ListingDetail {
  return {
    id: 'etsy-listing-1234567890',
    platform: 'etsy',
    externalId: '1234567890',
    url: LISTING_URL,
    title: 'Speckled ceramic mug',
    price: 24,
    currency: 'USD',
    sellerId: 'etsy-seller-FernAndInkStudio',
    seller: { externalId: 'FernAndInkStudio', name: 'Fern & Ink Studio' },
    rating: 4.8,
    reviewCount: 128,
    imageUrls: ['https://i.etsystatic.com/1234567890/r/il/abc/123/il_570xN.123.jpg'],
    images: ['https://i.etsystatic.com/1234567890/r/il/abc/123/il_570xN.123.jpg'],
    attributes: {},
    firstSeenAt: COLLECTED_AT,
    lastSeenAt: COLLECTED_AT,
    ...overrides,
  };
}

describe('parseProbeArgs', () => {
  it('parses space-separated and --name=value options', () => {
    expect(parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--scroll', '3'])).toEqual({
      platform: 'etsy',
      url: SEARCH_URL,
      scroll: 3,
    });

    expect(
      parseProbeArgs(['--platform=temu', `--url=${TEMU_SEARCH_URL}`, '--out=reports/temu.json']),
    ).toEqual({
      platform: 'temu',
      url: TEMU_SEARCH_URL,
      scroll: DEFAULT_SCROLL_STEPS,
      out: 'reports/temu.json',
    });

    expect(parseProbeArgs(['--platform', 'amazon', '--url', AMAZON_SEARCH_URL])).toMatchObject({
      platform: 'amazon',
      url: AMAZON_SEARCH_URL,
      scroll: DEFAULT_SCROLL_STEPS,
    });
  });

  it('rejects unknown platforms, bad URLs and out-of-range scroll steps', () => {
    expect(() => parseProbeArgs(['--platform', 'walmart', '--url', SEARCH_URL])).toThrow(
      'unsupported platform',
    );
    expect(() => parseProbeArgs(['--platform', 'etsy', '--url', 'not-a-url'])).toThrow(
      'absolute http(s) URL',
    );
    expect(() =>
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--scroll',
        String(MAX_SCROLL_STEPS + 1),
      ]),
    ).toThrow('--scroll');
    expect(() => parseProbeArgs(['platform', 'etsy'])).toThrow('unexpected argument');
    expect(() => parseProbeArgs(['--platform', 'etsy'])).toThrow('--url is required');
  });
});

describe('persistent profile and login options', () => {
  it('keeps the default fresh-headless mode when no profile/login option is given', () => {
    const options = parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL]);

    expect(options.profileDir).toBeUndefined();
    expect(options.headed).toBeUndefined();
    expect(options.loginSelector).toBeUndefined();
  });

  it('uses the default persistent profile for --headed and login options', () => {
    expect(parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--headed'])).toMatchObject({
      profileDir: DEFAULT_PROFILE_DIR,
      headed: true,
    });

    expect(
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--login-selector',
        '[data-account-menu]',
      ]),
    ).toMatchObject({
      profileDir: DEFAULT_PROFILE_DIR,
      headed: true,
      loginSelector: '[data-account-menu]',
      loginTimeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
    });
  });

  it('accepts an explicit profile and a headless persistent context', () => {
    const options = parseProbeArgs([
      '--platform',
      'temu',
      '--url',
      TEMU_SEARCH_URL,
      '--profile',
      '/tmp/marketplace-profile',
      '--headless',
    ]);

    expect(options.profileDir).toBe('/tmp/marketplace-profile');
    expect(options.headed).toBe(false);
    expect(options.loginSelector).toBeUndefined();
  });

  it('parses --login-only with a bounded login wait', () => {
    const options = parseProbeArgs([
      '--platform',
      'temu',
      '--url',
      TEMU_SEARCH_URL,
      '--login-only',
      '--login-selector',
      '[data-user-id]',
      '--login-timeout-ms',
      '60000',
    ]);

    expect(options).toMatchObject({
      loginOnly: true,
      profileDir: DEFAULT_PROFILE_DIR,
      headed: true,
      loginSelector: '[data-user-id]',
      loginTimeoutMs: 60_000,
    });
  });

  it('validates login-only, headless login and the timeout bounds', () => {
    expect(() =>
      parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--login-only']),
    ).toThrow('--login-only requires --login-selector');
    expect(() =>
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--login-only',
        '--login-selector',
        '#user',
        '--headless',
      ]),
    ).toThrow('requires a visible window');
    expect(() =>
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--login-selector',
        '#user',
        '--headless',
      ]),
    ).toThrow('--login-selector requires a visible window');
    expect(() =>
      parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--login-timeout-ms', '1000']),
    ).toThrow('--login-timeout-ms requires --login-selector');
    expect(() =>
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--login-selector',
        '#user',
        '--login-timeout-ms',
        '0',
      ]),
    ).toThrow('--login-timeout-ms');
    expect(() =>
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--login-selector',
        '#user',
        '--login-timeout-ms',
        String(MAX_LOGIN_TIMEOUT_MS + 1),
      ]),
    ).toThrow('--login-timeout-ms');
  });

  it('rejects conflicting or malformed profile flags', () => {
    expect(() =>
      parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--headed', '--headless']),
    ).toThrow('mutually exclusive');
    expect(() =>
      parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--headed=true']),
    ).toThrow('does not take a value');
    expect(() =>
      parseProbeArgs([
        '--platform',
        'etsy',
        '--url',
        SEARCH_URL,
        '--profile',
        '/tmp/one',
        '--profile',
        '/tmp/two',
      ]),
    ).toThrow('--profile may be given only once');
    expect(() =>
      parseProbeArgs(['--platform', 'etsy', '--url', SEARCH_URL, '--login-selector=']),
    ).toThrow('non-empty CSS selector');
  });
});

describe('login wait helpers', () => {
  it('resolves the selector and default timeout', () => {
    expect(resolveLoginWait(undefined, undefined)).toBeUndefined();
    expect(resolveLoginWait('  [data-user-id]  ', undefined)).toEqual({
      selector: '[data-user-id]',
      timeoutMs: DEFAULT_LOGIN_TIMEOUT_MS,
    });
    expect(resolveLoginWait('[data-user-id]', 5_000)).toEqual({
      selector: '[data-user-id]',
      timeoutMs: 5_000,
    });
    expect(() => resolveLoginWait('[data-user-id]', 0)).toThrow('--login-timeout-ms');
  });

  it('parses the default, minimum and maximum login timeouts', () => {
    expect(parseLoginTimeoutMs(undefined)).toBe(DEFAULT_LOGIN_TIMEOUT_MS);
    expect(parseLoginTimeoutMs('1')).toBe(1);
    expect(parseLoginTimeoutMs(String(MAX_LOGIN_TIMEOUT_MS))).toBe(MAX_LOGIN_TIMEOUT_MS);
    expect(() => parseLoginTimeoutMs('abc')).toThrow('--login-timeout-ms');
  });

  it('composes a preserved-profile timeout message', () => {
    const message = composeLoginTimeoutMessage({
      plan: { selector: '[data-account-menu]', timeoutMs: 12_345 },
      profileDir: '/tmp/marketplace-profile',
      navigationError: 'net::ERR_ABORTED',
      waitError: 'Timeout 12345ms exceeded',
    });

    expect(message).toContain('12345 ms');
    expect(message).toContain('[data-account-menu]');
    expect(message).toContain('profile at /tmp/marketplace-profile is preserved');
    expect(message).toContain('First-pass navigation failed: net::ERR_ABORTED');
    expect(message).toContain('Login wait error: Timeout 12345ms exceeded');
  });
});

describe('validateProbeTarget', () => {
  it('accepts Etsy, Temu and Amazon search and listing URLs', () => {
    expect(validateProbeTarget('etsy', SEARCH_URL).pageType).toBe('search');
    expect(validateProbeTarget('etsy', LISTING_URL).pageType).toBe('listing');
    expect(validateProbeTarget('temu', TEMU_SEARCH_URL).pageType).toBe('search');
    expect(validateProbeTarget('temu', TEMU_LISTING_URL).pageType).toBe('listing');
    expect(validateProbeTarget('amazon', AMAZON_SEARCH_URL).pageType).toBe('search');
    expect(validateProbeTarget('amazon', AMAZON_LISTING_URL).pageType).toBe('listing');
  });

  it('rejects cross-platform and unsupported page types', () => {
    expect(() => validateProbeTarget('etsy', TEMU_SEARCH_URL)).toThrow('not a etsy search');
    expect(() => validateProbeTarget('temu', SEARCH_URL)).toThrow('not a temu search');
    expect(() => validateProbeTarget('etsy', 'https://www.etsy.com/shop/FernAndInkStudio')).toThrow(
      'detected: seller',
    );
  });
});

describe('searchUrl', () => {
  it('builds the documented search URLs with plus-separated terms', () => {
    expect(searchUrl('etsy', 'ceramic mug')).toBe(SEARCH_URL);
    expect(searchUrl('temu', 'ceramic mug')).toBe(TEMU_SEARCH_URL);
    expect(searchUrl('amazon', 'ceramic mug')).toBe(AMAZON_SEARCH_URL);
    expect(() => searchUrl('etsy', '  ')).toThrow('must not be empty');
  });
});

describe('samePlatformHost', () => {
  it('keeps apex/www forms and rejects ccTLD or lookalike redirects', () => {
    expect(samePlatformHost(AMAZON_SEARCH_URL, 'https://www.amazon.com/s?k=ceramic+mug')).toBe(
      true,
    );
    expect(samePlatformHost(AMAZON_SEARCH_URL, 'https://amazon.com/s?k=ceramic+mug')).toBe(true);
    expect(samePlatformHost(AMAZON_SEARCH_URL, 'https://www.amazon.co.jp/s')).toBe(false);
    expect(samePlatformHost(AMAZON_SEARCH_URL, 'https://www.amazon.com.example.net/s')).toBe(false);
    expect(samePlatformHost(SEARCH_URL, 'https://www.etsy.com/search?q=mug')).toBe(true);
    expect(samePlatformHost(SEARCH_URL, 'https://www.temu.com/search_result.html')).toBe(false);
  });
});

describe('detectBlocked', () => {
  it('uses adapter-provided reasons first', () => {
    expect(detectBlocked({ reason: 'access_denied' })).toBe('forbidden');
    expect(detectBlocked({ reason: 'captcha' })).toBe('captcha');
    expect(detectBlocked({ reason: 'challenge' })).toBe('challenge');
  });

  it('maps HTTP statuses and page signals without bypassing anything', () => {
    expect(detectBlocked({ documentStatus: 403 })).toBe('forbidden');
    expect(detectBlocked({ documentStatus: 429 })).toBe('rate_limit');
    expect(detectBlocked({ title: 'Just a moment...' })).toBe('captcha');
    expect(detectBlocked({ title: 'Access Denied' })).toBe('forbidden');
    expect(detectBlocked({ finalUrl: 'https://www.etsy.com/signin?from=search' })).toBe('login');
    expect(
      detectBlocked({ finalUrl: SEARCH_URL, title: 'Ceramic mugs - Etsy', documentStatus: 200 }),
    ).toBeUndefined();
  });

  it('reads block reasons from typed adapter errors', () => {
    const error = new AppError('EXTRACTION_FAILED', 'Etsy returned a blocked page', {
      context: { reason: 'captcha' },
    });
    expect(blockedKindFromError(error)).toBe('captcha');
    expect(blockedKindFromError(new Error('boom'))).toBeUndefined();
  });
});

describe('coverage', () => {
  it('scores search listings and listing details without inventing values', () => {
    const full = searchListing();
    const detail = listingDetail();
    const missing = searchListing({
      title: ' ',
      url: 'not-a-url',
      price: undefined,
      rating: undefined,
      reviewCount: undefined,
      seller: undefined,
      images: [],
    });

    expect(itemHasField(full, 'id')).toBe(true);
    expect(itemHasField(full, 'currency')).toBe(true);
    expect(itemHasField(detail, 'price')).toBe(true);
    expect(itemHasField(detail, 'currency')).toBe(true);
    expect(itemHasField(missing, 'title')).toBe(false);
    expect(itemHasField(missing, 'url')).toBe(false);
    expect(itemHasField(missing, 'price')).toBe(false);
    expect(itemHasField(missing, 'image')).toBe(false);
    expect(itemHasField(missing, 'seller')).toBe(false);

    const coverage = buildCoverage([full, detail, missing]);
    expect(coverage.id).toEqual({ count: 3, total: 3, ratio: 1 });
    expect(coverage.title).toEqual({ count: 2, total: 3, ratio: 2 / 3 });
    expect(coverage.price).toEqual({ count: 2, total: 3, ratio: 2 / 3 });
    expect(coverage.rating).toEqual({ count: 2, total: 3, ratio: 2 / 3 });
    expect(coverage.image).toEqual({ count: 2, total: 3, ratio: 2 / 3 });

    expect(buildCoverage([]).seller).toEqual({ count: 0, total: 0, ratio: 0 });
  });
});

const reportItems: ProbeItem[] = [searchListing(), searchListing({ externalId: '2', title: '' })];

const reportInput: ProbeReportInput = {
  platform: 'etsy',
  requestedUrl: SEARCH_URL,
  finalUrl: SEARCH_URL,
  requestedPageType: 'search',
  startedAt: COLLECTED_AT,
  finishedAt: COLLECTED_AT,
  scrollSteps: 1,
  readable: true,
  pageType: 'search',
  pageTitle: 'Ceramic mugs - Etsy',
  documentStatus: 200,
  itemType: 'search',
  completeness: 0.86,
  items: reportItems,
  extractionMethod: 'adapter-dom-selector',
  warnings: ['search result 2: missing title', 'search result 2: missing title', ' ', 'blocked?'],
};

const report = buildProbeReport(reportInput);

describe('buildProbeReport', () => {
  it('reports page, item and coverage data', () => {
    expect(report.items).toBe(2);
    expect(report.itemType).toBe('search');
    expect(report.page).toEqual({
      type: 'search',
      title: 'Ceramic mugs - Etsy',
      documentStatus: 200,
    });
    expect(report.coverage.title.ratio).toBe(0.5);
    expect(report.coverage.id.ratio).toBe(1);
    expect(report.completeness).toBe(0.86);
    expect(report.adapter.mode).toBe('live-dom');
    // Report URLs never carry search/session query parameters.
    expect(report.requestedUrl).toBe('https://www.etsy.com/search');
    expect(report.finalUrl).toBe('https://www.etsy.com/search');
  });

  it('aggregates warnings while keeping the raw count', () => {
    expect(report.warningCount).toBe(3);
    expect(report.warnings).toEqual(['search result 2: missing title', 'blocked?']);
    expect(aggregateWarnings(['a', ' a ', 'b', ''], 1)).toEqual(['a']);
  });

  it('formats and serializes a readable report', () => {
    const text = formatProbeReport(report);
    expect(text).toContain('marketplace probe: etsy');
    expect(text).toContain('target: search');
    expect(text).toContain('page: search (HTTP 200)');
    expect(text).toContain('items: 2 (search)');
    expect(text).toContain('coverage: id 100.0%');
    expect(text).toContain('warnings: 3 total, 2 unique');

    const json = serializeProbeReport(report);
    expect(json.endsWith('\n')).toBe(true);
    expect(JSON.parse(json)).toMatchObject({ version: 1, items: 2, platform: 'etsy' });
  });
});

describe('report redaction', () => {
  it('keeps only origin and pathname for report URLs', () => {
    expect(
      redactReportUrl(
        'https://www.temu.com/login.html?from=https%3A%2F%2Fwww.temu.com%2Fsearch_result.html&_x_sessn_id=secret#fragment',
      ),
    ).toBe('https://www.temu.com/login.html');
    expect(redactReportUrl(SEARCH_URL)).toBe('https://www.etsy.com/search');
    expect(redactReportUrl('chrome-error://chromewebdata/?_x_sessn_id=secret')).toBe(
      'chrome-error://chromewebdata/',
    );
  });

  it('redacts URL-shaped substrings in page titles', () => {
    expect(redactReportText('Login https://www.temu.com/login.html?_x_sessn_id=secret now')).toBe(
      'Login https://www.temu.com/login.html now',
    );
    expect(redactReportText('Temu｜ログイン')).toBe('Temu｜ログイン');
  });

  it('redacts report fields when formatting and serializing', () => {
    const sensitive = {
      ...report,
      requestedUrl:
        'https://www.temu.com/login.html?from=https%3A%2F%2Fwww.temu.com%2Fsearch_result.html&_x_sessn_id=secret',
      finalUrl:
        'https://www.temu.com/login.html?from=https%3A%2F%2Fwww.temu.com%2Fsearch_result.html&_x_sessn_id=secret#fragment',
      page: {
        ...report.page,
        title: 'Temu https://www.temu.com/login.html?_x_sessn_id=secret',
      },
    };

    const text = formatProbeReport(sensitive);
    expect(text).toContain('url: https://www.temu.com/login.html');
    expect(text).not.toContain('_x_sessn_id');
    expect(text).toContain('title: Temu https://www.temu.com/login.html');

    const json = serializeProbeReport(sensitive);
    expect(json).not.toContain('_x_sessn_id');
    expect(JSON.parse(json)).toMatchObject({
      requestedUrl: 'https://www.temu.com/login.html',
      finalUrl: 'https://www.temu.com/login.html',
      page: { title: 'Temu https://www.temu.com/login.html' },
    });
  });
});

describe('page type reporting', () => {
  it('labels URL fallback as requested and adapter evidence as observed', () => {
    expect(resolveReportedPageType('unknown', 'search')).toEqual({
      type: 'search',
      source: 'requested',
    });
    expect(resolveReportedPageType('listing', 'search')).toEqual({
      type: 'listing',
      source: 'observed',
    });
  });

  it('carries the requested-type label into the report', () => {
    const requested = buildProbeReport({
      ...reportInput,
      pageTypeSource: 'requested',
    });

    expect(requested.page.typeSource).toBe('requested');
    expect(formatProbeReport(requested)).toContain('page: search (HTTP 200, requested type)');
    expect(JSON.parse(serializeProbeReport(requested)).page.typeSource).toBe('requested');
  });
});

describe('pre-hydration block guard', () => {
  it('skips hydration for block signals and allows normal search pages', () => {
    expect(shouldSkipHydration({ documentStatus: 403 })).toBe(true);
    expect(shouldSkipHydration({ title: 'Just a moment...' })).toBe(true);
    expect(
      shouldSkipHydration({
        finalUrl: SEARCH_URL,
        title: 'Ceramic mugs - Etsy',
        documentStatus: 200,
      }),
    ).toBe(false);
  });
});
describe('readability and timing helpers', () => {
  it('rejects browser error pages and accepts real http documents', () => {
    expect(
      isProbeReadable({
        finalUrl: 'https://www.etsy.com/search',
        documentStatus: 200,
        htmlLength: 10,
      }),
    ).toBe(true);
    expect(isProbeReadable({ finalUrl: 'chrome-error://chromewebdata/', htmlLength: 100 })).toBe(
      false,
    );
    expect(isProbeReadable({ finalUrl: 'https://www.etsy.com/', htmlLength: 0 })).toBe(false);
  });

  it('keeps scroll jitter in the documented range', () => {
    expect(scrollJitterMs(() => 0)).toBeGreaterThanOrEqual(1_500);
    expect(scrollJitterMs(() => 1)).toBeLessThanOrEqual(3_000);
    expect(scrollJitterMs(() => Number.NaN)).toBe(1_500);
  });
});
