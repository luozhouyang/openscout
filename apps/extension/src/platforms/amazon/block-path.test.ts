/**
 * Integration coverage for the Amazon block path through the real registry,
 * extraction runtime and page probe. The adapter-only tests prove parsing;
 * these prove a blocked page keeps its CAPTCHA/FORBIDDEN/RATE_LIMITED code
 * instead of collapsing into CONNECTOR_UNSUPPORTED/unknown_page.
 */
import { AppError } from '@product-scout/shared';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { AmazonAdapter } from './adapter.ts';
import { AdapterRegistry } from '../../../adapters/base/registry';
import type { ExtractPageInput } from '../../../execution/dispatcher.ts';
import { toPageResult } from '../../../execution/page-runtime.ts';
import { runExtraction } from '../../runtime/page/extraction-runtime.ts';
import { probeCurrentPage } from '../../runtime/page/page-probe.ts';

const SEARCH_URL = 'https://www.amazon.com/s?k=ceramic+mug';
const DETAIL_URL = 'https://www.amazon.com/dp/B0DCGLKZCQ';
const CAPTCHA_URL = 'https://www.amazon.com/errors/validateCaptcha';
const ASIN = 'B0DCGLKZCQ';

function page(body: string, url: string, title = 'Amazon.com'): Document {
  return new JSDOM(
    `<!doctype html><html lang="en-us"><head><title>${title}</title></head><body>${body}</body></html>`,
    { url },
  ).window.document;
}

function registry(): AdapterRegistry {
  const instance = new AdapterRegistry();
  instance.register(new AmazonAdapter());
  return instance;
}

function searchCard(asin: string, title: string): string {
  return `<div role="listitem" data-asin="${asin}" data-component-type="s-search-result"><div class="s-card-container"><h2><span>${title}</span></h2><img class="s-image" src="https://m.media-amazon.com/images/I/71wbHduX9UL._AC_UL320_.jpg"></div></div>`;
}

function searchPage(titles: readonly string[]): Document {
  const cards = titles
    .map((title, index) => searchCard(`B0BLOCK${String(index).padStart(3, '0')}`, title))
    .join('');
  return page(
    `<div data-component-type="s-search-results"><div class="s-main-slot">${cards}</div></div>`,
    SEARCH_URL,
    'Amazon.com : ceramic mug',
  );
}

function detailPage(title: string): Document {
  return page(
    `<input type="hidden" id="ASIN" name="ASIN" value="${ASIN}"><span id="productTitle">${title}</span>`,
    DETAIL_URL,
    `Amazon.com | ${title}: Books`,
  );
}

function input(action: 'search' | 'listing_detail' = 'search', url = SEARCH_URL): ExtractPageInput {
  return {
    task: {
      taskId: 'task-amazon-block',
      platform: 'amazon',
      action,
      url,
      status: 'running',
      recordsCollected: 0,
      createdAt: '2026-12-13T00:00:00.000Z',
      updatedAt: '2026-12-13T00:00:00.000Z',
    } as ExtractPageInput['task'],
    taskId: 'task-amazon-block',
    platform: 'amazon',
    action,
    url,
    pageIndex: 0,
  };
}

function thrownBy(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('Amazon block path through the real registry', () => {
  it('does not claim a foreign host captcha as an Amazon block page', () => {
    const document = page(
      '<div id="captcha-container"></div><h1>Enter the characters you see below</h1>',
      'https://www.etsy.com/magazine/mugs',
    );

    expect(registry().detect('https://www.etsy.com/magazine/mugs', document)).toBeUndefined();
  });

  it('keeps a captcha page detection instead of discarding the unknown page type', () => {
    const document = page(
      '<form action="/errors/validateCaptcha"></form><h1>Enter the characters you see below</h1>',
      CAPTCHA_URL,
      'Robot Check',
    );

    const detection = registry().detect(CAPTCHA_URL, document);
    expect(detection?.page).toMatchObject({
      platform: 'amazon',
      pageType: 'unknown',
      blocked: { code: 'CAPTCHA', reason: 'captcha' },
    });
  });

  it('fails content extraction with CAPTCHA and preserves it across toPageResult', async () => {
    const document = page(
      '<form action="/errors/validateCaptcha"></form><h1>Enter the characters you see below</h1>',
      CAPTCHA_URL,
      'Robot Check',
    );

    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: CAPTCHA_URL,
      readinessTimeoutMs: 100,
    });
    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'CAPTCHA',
      retryable: false,
      reason: 'captcha',
      pageUrl: CAPTCHA_URL,
    });

    const error = thrownBy(() => toPageResult(outcome, input('search', CAPTCHA_URL)));
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ code: 'CAPTCHA', retryable: false });
  });

  it('maps a 503 Amazon page to RATE_LIMITED through the content runtime', async () => {
    const document = page('<h1>503 Service Unavailable</h1>', SEARCH_URL, 'Amazon.com');
    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: SEARCH_URL,
      readinessTimeoutMs: 100,
    });

    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'RATE_LIMITED',
      retryable: false,
      reason: 'rate_limited',
    });
    expect(thrownBy(() => toPageResult(outcome, input()))).toMatchObject({
      code: 'RATE_LIMITED',
      retryable: false,
    });
  });

  it('maps an access-denied Amazon page to FORBIDDEN', async () => {
    const document = page('<h1>Access Denied</h1>', SEARCH_URL, 'Amazon.com');
    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: SEARCH_URL,
      readinessTimeoutMs: 100,
    });

    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'FORBIDDEN',
      retryable: false,
      reason: 'access_denied',
    });
  });

  it('does not block a search page whose product title is "Access Denied"', async () => {
    const document = searchPage(['Access Denied']);
    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: SEARCH_URL,
      readinessTimeoutMs: 100,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.data).toHaveLength(1);
    expect(outcome.result.data[0]).toMatchObject({ title: 'Access Denied' });
  });

  it('does not block a product detail page titled "Are You a Robot? Book"', async () => {
    const document = detailPage('Are You a Robot? Book');
    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: DETAIL_URL,
      readinessTimeoutMs: 100,
      action: 'listing_detail',
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.result.data[0]).toMatchObject({ title: 'Are You a Robot? Book' });
  });
});

describe('Amazon block path through the page probe', () => {
  it('returns the stable captcha block instead of unknown_page', async () => {
    const document = page(
      '<form action="/errors/validateCaptcha"></form><h1>Enter the characters you see below</h1>',
      CAPTCHA_URL,
      'Robot Check',
    );
    const result = await probeCurrentPage({
      registry: registry(),
      document,
      url: CAPTCHA_URL,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'CAPTCHA',
      retryable: false,
      reason: 'captcha',
      blocked: 'captcha',
    });
  });

  it('returns rate_limited for a 503 Amazon page', async () => {
    const document = page('<h1>503 Service Unavailable</h1>', SEARCH_URL, 'Amazon.com');
    const result = await probeCurrentPage({
      registry: registry(),
      document,
      url: SEARCH_URL,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'RATE_LIMITED',
      retryable: false,
      blocked: 'rate_limited',
    });
  });

  it('returns access_denied for an Amazon access-denied page', async () => {
    const document = page('<h1>Access Denied</h1>', SEARCH_URL, 'Amazon.com');
    const result = await probeCurrentPage({
      registry: registry(),
      document,
      url: SEARCH_URL,
    });

    expect(result).toMatchObject({
      ok: false,
      errorCode: 'FORBIDDEN',
      retryable: false,
      blocked: 'access_denied',
    });
  });

  it('does not block a no-card page whose #g contains block-like recommendation titles', async () => {
    const document = page(
      '<div id="g"><h2>Access Denied: A Novel</h2><h2>Are You a Robot? Book</h2></div>',
      SEARCH_URL,
      'Amazon.com : ceramic mug',
    );
    const result = await probeCurrentPage({
      registry: registry(),
      document,
      url: SEARCH_URL,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items).toEqual([]);
  });

  it('still probes a normal search page whose card title says "Access Denied"', async () => {
    const result = await probeCurrentPage({
      registry: registry(),
      document: searchPage(['Access Denied']),
      url: SEARCH_URL,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.items[0]?.title).toBe('Access Denied');
  });
});
