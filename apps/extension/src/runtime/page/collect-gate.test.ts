/**
 * Content-level gate regression: a blocked Amazon page must win over the
 * task's expected-login check, otherwise AUTH_STATE_MISMATCH hides
 * CAPTCHA/FORBIDDEN from pacing.
 */
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

import { AmazonAdapter } from '../../platforms/amazon/adapter.ts';
import { AdapterRegistry } from '../../../adapters/base/registry';
import { evaluateCollectGate } from './collect-gate';
import { detectPage } from './page-detector.ts';

const SEARCH_URL = 'https://www.amazon.com/s?k=ceramic+mug';
const CAPTCHA_URL = 'https://www.amazon.com/errors/validateCaptcha';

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

function searchCard(): string {
  return '<div data-asin="B0DCGLKZCQ" data-component-type="s-search-result"><h2><span>Ceramic mug</span></h2></div>';
}

function searchPage(extra = ''): Document {
  return page(
    `<div data-component-type="s-search-results"><div class="s-main-slot">${searchCard()}</div></div>${extra}`,
    SEARCH_URL,
    'Amazon.com : ceramic mug',
  );
}

function captchaPage(): Document {
  return page(
    '<form action="/errors/validateCaptcha"></form><h1>Enter the characters you see below</h1>',
    CAPTCHA_URL,
    'Robot Check',
  );
}

function detectionFor(document: Document, url = document.URL) {
  return detectPage(registry(), url, document);
}

describe('evaluateCollectGate', () => {
  it('returns CAPTCHA before the expected-auth mismatch on a blocked page', () => {
    const document = captchaPage();
    const detection = detectionFor(document);
    expect(detection?.page.blocked?.code).toBe('CAPTCHA');
    expect(detection?.page.authState).toBe('unknown');

    expect(
      evaluateCollectGate({
        expectedAuthState: 'authenticated',
        detection,
        document,
      }),
    ).toMatchObject({
      kind: 'blocked',
      block: { code: 'CAPTCHA', reason: 'captcha', message: expect.any(String) },
    });
  });

  it('returns RATE_LIMITED before the expected-auth mismatch', () => {
    const document = page('<h1>503 Service Unavailable</h1>', SEARCH_URL);
    const detection = detectionFor(document);

    expect(
      evaluateCollectGate({
        expectedAuthState: 'authenticated',
        detection,
        document,
      }),
    ).toMatchObject({
      kind: 'blocked',
      block: { code: 'RATE_LIMITED', reason: 'rate_limited' },
    });
  });

  it('keeps the expected-auth mismatch on a normal page', () => {
    const document = searchPage();
    const detection = detectionFor(document);
    expect(detection?.page.blocked).toBeUndefined();

    expect(
      evaluateCollectGate({
        expectedAuthState: 'authenticated',
        detection,
        document,
      }),
    ).toEqual({
      kind: 'auth_mismatch',
      message: 'Expected authenticated page but detected unknown',
    });
  });

  it('proceeds when the page auth state matches', () => {
    const document = searchPage('<a id="nav-item-signout" href="/gp/sign-in.html">Sign Out</a>');
    const detection = detectionFor(document);
    expect(detection?.page.authState).toBe('authenticated');

    expect(
      evaluateCollectGate({
        expectedAuthState: 'authenticated',
        detection,
        document,
      }),
    ).toEqual({ kind: 'proceed' });
  });

  it('proceeds without an auth expectation on a normal page', () => {
    const document = searchPage();
    expect(
      evaluateCollectGate({
        detection: detectionFor(document),
        document,
      }),
    ).toEqual({ kind: 'proceed' });
  });
});
