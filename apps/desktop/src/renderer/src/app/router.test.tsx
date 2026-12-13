import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { NAV_ITEMS, SETTINGS_NAV_ITEM } from '../components/app-sidebar';
import { DiscoveryPage } from '../routes/discovery';
import { NotFoundPage } from '../routes/not-found';
import { readHashPath, readProductId, resolveRoute } from './router';

const ALL_NAV_ITEMS = [...NAV_ITEMS, SETTINGS_NAV_ITEM];

describe('navigation/route parity', () => {
  it('resolves every sidebar target to a real route', () => {
    for (const item of ALL_NAV_ITEMS) {
      expect(resolveRoute(item.to), `${item.title} (${item.to})`).not.toBe(NotFoundPage);
    }
  });

  it('routes discovery child paths to the discovery page', () => {
    for (const path of [
      '/discovery/trending',
      '/discovery/niches',
      '/discovery/opportunities',
      '/discovery/market',
      '/discovery/social',
    ]) {
      expect(resolveRoute(path), path).not.toBe(NotFoundPage);
    }
  });

  it('routes product detail paths to the product page component', () => {
    expect(resolveRoute('/products/p1')).not.toBe(NotFoundPage);
    expect(resolveRoute('/products/p1')).not.toBe(resolveRoute('/products'));
  });

  it('reads a product id from a product detail hash', () => {
    expect(readProductId('#/products/p1')).toBe('p1');
    expect(readProductId('#/products/p1?tab=reviews')).toBe('p1');
    expect(readProductId('#/products')).toBeUndefined();
  });

  it('maps legacy paths to redirect components', () => {
    expect(resolveRoute('/listings')).not.toBe(NotFoundPage);
    expect(resolveRoute('/market/customer')).not.toBe(NotFoundPage);
  });

  it('redirects the bare discovery path to the trending page', () => {
    const RedirectComponent = resolveRoute('/discovery');
    expect(RedirectComponent).not.toBe(NotFoundPage);
    expect(RedirectComponent).not.toBe(DiscoveryPage);

    window.location.hash = '#/discovery';
    const { unmount } = render(<RedirectComponent />);
    expect(window.location.hash).toBe('#/discovery/trending');
    unmount();
    window.location.hash = '';
  });

  it('normalizes hash paths to canonical routes', () => {
    expect(readHashPath('')).toBe('/dashboard');
    expect(readHashPath('#')).toBe('/dashboard');
    expect(readHashPath('#/')).toBe('/dashboard');
    expect(readHashPath('#/dashboard/')).toBe('/dashboard');
    expect(readHashPath('dashboard')).toBe('/dashboard');
    expect(readHashPath('#/foo')).toBe('/foo');
    expect(readHashPath('#/market/trend?range=30d')).toBe('/market/trend');
  });

  it('falls back to NotFound for unmatched paths', () => {
    expect(resolveRoute(readHashPath('#/does-not-exist'))).toBe(NotFoundPage);
  });
});
