import { describe, expect, it } from 'vitest';

import {
  PLATFORM_HOST_PERMISSIONS,
  PLATFORM_MANIFESTS,
  PLATFORM_MATCHES,
  readinessSelectors,
} from './platform-manifest.ts';

describe('platform manifest', () => {
  it('has one match and host permission per platform host', () => {
    expect(PLATFORM_MATCHES).toEqual([
      'https://www.etsy.com/*',
      'https://www.temu.com/*',
      'https://www.amazon.com/*',
    ]);
    expect(PLATFORM_HOST_PERMISSIONS).toEqual([
      'https://www.etsy.com/*',
      'https://www.temu.com/*',
      'https://www.amazon.com/*',
    ]);
  });

  it('does not duplicate host lists or grant per-path permissions', () => {
    expect(PLATFORM_MATCHES).not.toContain('https://www.etsy.com/listing/*');
    expect(new Set(PLATFORM_MATCHES).size).toBe(PLATFORM_MATCHES.length);
    expect(new Set(PLATFORM_HOST_PERMISSIONS).size).toBe(PLATFORM_HOST_PERMISSIONS.length);
  });

  it('registers every platform with auth and readiness data', () => {
    expect(PLATFORM_MANIFESTS.map((entry) => entry.platform)).toEqual(['etsy', 'temu', 'amazon']);
    for (const entry of PLATFORM_MANIFESTS) {
      expect(entry.auth.authenticated.length).toBeGreaterThan(0);
      expect(entry.auth.anonymous.length).toBeGreaterThan(0);
    }
  });

  it('keeps the calibrated Etsy auth candidates', () => {
    const etsy = PLATFORM_MANIFESTS.find((entry) => entry.platform === 'etsy');
    expect(etsy?.auth).toEqual({
      authenticated: ['[data-account-menu]', 'a[href*="/you/"]'],
      anonymous: ['a[href*="/signin"]', '[data-testid="sign-in"]'],
    });
  });

  it('keeps the calibrated Temu auth candidates', () => {
    const temu = PLATFORM_MANIFESTS.find((entry) => entry.platform === 'temu');
    expect(temu?.auth).toEqual({
      authenticated: ['[data-testid="user-menu"]', '[data-user-id]'],
      anonymous: ['[data-testid="login"]', 'a[href*="/login"]'],
    });
  });

  it('keeps the calibrated Amazon nav and readiness hooks', () => {
    const amazon = PLATFORM_MANIFESTS.find((entry) => entry.platform === 'amazon');
    expect(amazon?.auth.authenticated).toContain('#nav-item-signout');
    expect(amazon?.auth.authenticated).toContain(
      'a#nav-link-accountList[href*="/gp/css/homepage.html"]',
    );
    expect(amazon?.auth.anonymous).toContain('a[data-nav-role="signin"]');
    expect(readinessSelectors('amazon', 'search')).toContain(
      '[data-component-type="s-search-results"]',
    );
    expect(readinessSelectors('amazon', 'listing')).toEqual(
      expect.arrayContaining(['span#productTitle', 'input#ASIN']),
    );
    expect(readinessSelectors('amazon', 'reviews')).toContain('#cm_cr-review_list');
    expect(readinessSelectors('amazon', 'reviews')).not.toContain('span#productTitle');
  });

  it('returns readiness selectors without a platform switch in the caller', () => {
    expect(readinessSelectors('etsy', 'search')).toContain(
      '[data-search-results] [data-listing-card-v2], [data-search-results] li.wt-list-unstyled',
    );
    expect(readinessSelectors('temu', 'search').length).toBeGreaterThan(0);
    expect(readinessSelectors('etsy', 'unknown')).toEqual([]);
  });

  it('keeps empty and error markers in every gated selector set', () => {
    const etsySearch = readinessSelectors('etsy', 'search');
    expect(etsySearch).toContain('[data-empty-state]');
    expect(etsySearch).toContain('[data-error-code]');
    expect(readinessSelectors('etsy', 'search')).not.toContain('#content');
    expect(readinessSelectors('etsy', 'search')).not.toContain('main');
  });

  it('returns no selectors for an unregistered platform', () => {
    expect(readinessSelectors('walmart', 'search')).toEqual([]);
  });
});
