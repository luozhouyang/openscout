import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { AppError } from '@product-scout/shared';
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PlatformAdapter } from '@product-scout/contracts';
import { AdapterRegistry } from '../../../adapters/base/registry';
import { requiredSelectors } from './page-detector.ts';
import { runExtraction } from './extraction-runtime.ts';

const NOW = '2026-12-07T00:00:00.000Z';
const INITIAL_URL = window.location.href;
const MARKETPLACE_FIXTURES = [
  join(process.cwd(), 'tests/fixtures/marketplace'),
  join(process.cwd(), '../../tests/fixtures/marketplace'),
].find((candidate) => existsSync(candidate));

function fixtureDocument(relativePath: string, url: string): Document {
  if (MARKETPLACE_FIXTURES === undefined) {
    throw new Error('Marketplace fixtures directory was not found');
  }
  return new JSDOM(readFileSync(join(MARKETPLACE_FIXTURES, relativePath), 'utf8'), { url }).window
    .document;
}

/** Empty Etsy-like adapter; records whether an item was present when called. */
function emptyAdapter(probes: boolean[] = []): PlatformAdapter {
  return {
    platform: 'etsy',
    detectPage(url: string) {
      return { platform: 'etsy', url, pageType: 'search', detectedAt: NOW };
    },
    async extractSearchResults(document: Document) {
      probes.push(document.querySelector('[data-listing-id]') !== null);
      return {
        data: [],
        sourceUrl: document.URL,
        extractedAt: NOW,
        completeness: 0,
        warnings: ['search: no result cards found'],
      };
    },
    async extractListingDetail(document: Document) {
      return {
        data: [],
        sourceUrl: document.URL,
        extractedAt: NOW,
        completeness: 0,
        warnings: [],
      };
    },
  };
}

function registry(probes: boolean[] = []): AdapterRegistry {
  const instance = new AdapterRegistry();
  instance.register(emptyAdapter(probes));
  return instance;
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

describe('extraction runtime readiness', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
    document.body.innerHTML = '';
  });

  afterEach(() => {
    window.history.replaceState({}, '', INITIAL_URL);
    document.body.innerHTML = '';
  });

  it('treats an explicit empty-state page as a successful empty extraction', async () => {
    document.body.innerHTML =
      '<main id="content"><div data-empty-state>No results found</div></main>';
    const probes: boolean[] = [];

    const outcome = await runExtraction({
      registry: registry(probes),
      document,
      url: window.location.href,
    });

    expect(outcome).toMatchObject({
      ok: true,
      pageUrl: window.location.href,
      action: 'search',
      result: { data: [], warnings: ['search: no result cards found'] },
    });
    expect(probes).toEqual([false]);
  });

  it('does not treat a generic page shell as ready', async () => {
    document.body.innerHTML = '<main id="content"><div id="main"></div></main>';
    const probes: boolean[] = [];

    const outcome = await runExtraction({
      registry: registry(probes),
      document,
      url: window.location.href,
      readinessTimeoutMs: 150,
    });

    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'EXTRACTION_FAILED',
      retryable: true,
    });
    expect(probes).toEqual([]);
  });

  it('waits for result items before extracting a hydrated page', async () => {
    document.body.innerHTML = '<main id="content"></main>';
    const probes: boolean[] = [];

    const pending = runExtraction({
      registry: registry(probes),
      document,
      url: window.location.href,
      readinessTimeoutMs: 1_500,
    });

    await sleep(25);
    expect(probes).toEqual([]);

    const main = document.querySelector('main');
    expect(main).not.toBeNull();
    main?.insertAdjacentHTML(
      'beforeend',
      '<div data-search-results><div data-listing-id="1"></div></div>',
    );

    const outcome = await pending;
    expect(outcome.ok).toBe(true);
    expect(probes).toEqual([true]);
  });

  it('gates on item or empty/error markers, never generic shell containers', () => {
    const etsySearch = requiredSelectors('etsy', 'search');
    expect(etsySearch.some((selector) => selector.includes('[data-search-results]'))).toBe(true);
    expect(etsySearch).toContain('[data-empty-state]');
    expect(etsySearch).not.toContain('#content');
    expect(etsySearch).not.toContain('main');

    const etsyReviews = requiredSelectors('etsy', 'reviews');
    expect(etsyReviews.some((selector) => selector.includes('[data-review-id]'))).toBe(true);
    expect(etsyReviews).toContain('[data-empty-state]');

    const temuSearch = requiredSelectors('temu', 'search');
    expect(temuSearch).not.toContain('#main');
    expect(temuSearch).not.toContain('main');
    expect(temuSearch).toContain('[data-empty-state]');
  });

  it('rejects a genuinely different document with a retryable typed failure', async () => {
    document.body.innerHTML = '<div data-empty-state></div>';

    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: 'https://www.etsy.com/search?q=mug',
    });

    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'EXTRACTION_FAILED',
      retryable: true,
      pageUrl: window.location.href,
      result: { data: [], records: [], sourceUrl: window.location.href },
    });
    expect(outcome.ok ? '' : outcome.message).toContain('does not match the live document');
  });

  it('accepts a redirect that adds non-tracking query parameters', async () => {
    window.history.replaceState({}, '', '/search?q=mug&ref=nav');
    document.body.innerHTML = '<div data-empty-state></div>';

    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: `${window.location.origin}/search?q=mug`,
    });

    expect(outcome.ok).toBe(true);
  });

  it('accepts a tracking-parameter variant of the same document', async () => {
    window.history.replaceState({}, '', '/search?q=mug');
    document.body.innerHTML = '<div data-empty-state></div>';

    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: `${window.location.origin}/search?q=mug&utm_source=newsletter`,
    });

    expect(outcome.ok).toBe(true);
  });

  it('rejects a changed pagination parameter', async () => {
    window.history.replaceState({}, '', '/search?q=mug&page=1');
    document.body.innerHTML = '<div data-empty-state></div>';

    const outcome = await runExtraction({
      registry: registry(),
      document,
      url: `${window.location.origin}/search?q=mug&page=2`,
    });

    expect(outcome).toMatchObject({ ok: false, errorCode: 'EXTRACTION_FAILED' });
  });

  it('preserves an adapter failure reason for pacing classification', async () => {
    document.body.innerHTML = '<div data-empty-state></div>';
    const adapter = emptyAdapter();
    adapter.extractSearchResults = async () => {
      throw new AppError('EXTRACTION_FAILED', 'Etsy returned a blocked page', {
        retryable: true,
        context: { reason: 'captcha' },
      });
    };
    const instance = new AdapterRegistry();
    instance.register(adapter);

    const outcome = await runExtraction({
      registry: instance,
      document,
      url: window.location.href,
    });

    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'EXTRACTION_FAILED',
      retryable: true,
      reason: 'captcha',
    });
  });

  describe('blocked page pre-flight', () => {
    const cases = [
      {
        label: 'Etsy captcha',
        fixture: 'etsy/captcha.html',
        url: 'https://www.etsy.com/search?q=mug',
        code: 'CAPTCHA',
        reason: 'captcha',
      },
      {
        label: 'Etsy forbidden',
        fixture: 'etsy/forbidden.html',
        url: 'https://www.etsy.com/search?q=mug',
        code: 'FORBIDDEN',
        reason: 'access_denied',
      },
      {
        label: 'Temu captcha',
        fixture: 'temu/captcha.html',
        url: 'https://www.temu.com/search_result.html?search_key=mug',
        code: 'CAPTCHA',
        reason: 'captcha',
      },
      {
        label: 'Temu forbidden',
        fixture: 'temu/forbidden.html',
        url: 'https://www.temu.com/search_result.html?search_key=mug',
        code: 'FORBIDDEN',
        reason: 'access_denied',
      },
    ] as const;

    for (const testCase of cases) {
      it(`${testCase.label} fails fast without adapter extraction`, async () => {
        const adapter = emptyAdapter();
        const extract = vi.fn().mockResolvedValue({
          data: [],
          sourceUrl: testCase.url,
          extractedAt: NOW,
          completeness: 0,
          warnings: [],
        });
        adapter.extractSearchResults = extract;
        const instance = new AdapterRegistry();
        instance.register(adapter);

        const outcome = await runExtraction({
          registry: instance,
          document: fixtureDocument(testCase.fixture, testCase.url),
          url: testCase.url,
          readinessTimeoutMs: 100,
        });

        expect(outcome).toMatchObject({
          ok: false,
          errorCode: testCase.code,
          retryable: false,
          reason: testCase.reason,
          pageUrl: testCase.url,
          result: { data: [], records: [] },
        });
        expect(extract).not.toHaveBeenCalled();
      });
    }
  });

  it('keeps NOT_IMPLEMENTED code and its empty-result envelope', async () => {
    document.body.innerHTML = '<div data-empty-state></div>';

    const outcome = await runExtraction({
      registry: registry(),
      document,
      action: 'seller_detail',
      url: window.location.href,
    });

    expect(outcome).toMatchObject({
      ok: false,
      errorCode: 'NOT_IMPLEMENTED',
      pageUrl: window.location.href,
      result: { data: [], records: [], completeness: 0 },
    });
  });
});
