import { describe, expect, it, vi } from 'vitest';

import {
  INTEGRATIONS_NAV_ITEM,
  NAV_ITEMS,
  OPS_NAV_ITEMS,
  SETTINGS_NAV_ITEM,
} from '../../src/components/app-sidebar';
import { ComparePage } from '../../src/routes/compare';
import { KeywordsPage } from '../../src/routes/keywords';
import { NotFoundPage } from '../../src/routes/not-found';
import { readHashPath, readProductId, resolveRoute } from '../../src/app/router';

vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock(() => Promise.resolve(undefined));
});

const ALL_NAV_ITEMS = [...OPS_NAV_ITEMS, ...NAV_ITEMS, INTEGRATIONS_NAV_ITEM, SETTINGS_NAV_ITEM];

describe('navigation/route parity', () => {
  it('resolves every sidebar target to a real route', () => {
    for (const item of ALL_NAV_ITEMS) {
      expect(resolveRoute(item.to), `${item.title} (${item.to})`).not.toBe(NotFoundPage);
    }
  });

  it('resolves every ops workspace route to a non-NotFound page', () => {
    const opsPaths = [
      '/ops',
      '/ops/stores',
      '/ops/products',
      '/ops/orders',
      '/ops/suppliers',
      '/ops/logistics',
      '/ops/ads',
    ];
    for (const routePath of opsPaths) {
      expect(resolveRoute(routePath), routePath).not.toBe(NotFoundPage);
    }
    expect(new Set(opsPaths.map((routePath) => resolveRoute(routePath))).size).toBe(
      opsPaths.length,
    );
  });

  it('routes ops sub-paths to their module page instead of NotFound', () => {
    for (const [rawPath, parent] of [
      ['/ops/stores/store-1', '/ops/stores'],
      ['/ops/products/product-1', '/ops/products'],
      ['/ops/orders/order-1', '/ops/orders'],
      ['/ops/suppliers/supplier-1', '/ops/suppliers'],
      ['/ops/logistics?orderId=order-1', '/ops/logistics'],
      ['/ops/ads/campaign-1', '/ops/ads'],
    ] as const) {
      const routePath = rawPath.includes('?') ? readHashPath(`#${rawPath}`) : rawPath;
      expect(resolveRoute(routePath), rawPath).not.toBe(NotFoundPage);
      expect(resolveRoute(routePath), rawPath).toBe(resolveRoute(parent));
    }
  });

  it('does not resolve unknown ops paths to a page', () => {
    expect(resolveRoute('/ops/unknown')).toBe(NotFoundPage);
  });

  it('routes discovery child paths to the discovery page', () => {
    for (const path of [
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

  it('routes listings to the collection results workspace', () => {
    expect(resolveRoute('/listings')).not.toBe(NotFoundPage);
    expect(resolveRoute('/listings')).not.toBe(resolveRoute('/collection'));
  });

  it('routes /compare to the product comparison page', () => {
    expect(resolveRoute('/compare')).toBe(ComparePage);
    expect(resolveRoute(readHashPath('#/compare?ids=a,b,c'))).toBe(ComparePage);
  });

  it('routes /keywords to the keyword workspace page', () => {
    expect(resolveRoute('/keywords')).toBe(KeywordsPage);
  });

  it('routes /integrations to the integrations page', () => {
    expect(resolveRoute('/integrations')).not.toBe(NotFoundPage);
    expect(INTEGRATIONS_NAV_ITEM.to).toBe('/integrations');
  });

  it('reads a product id from a product detail hash', () => {
    expect(readProductId('#/products/p1')).toBe('p1');
    expect(readProductId('#/products/p1?tab=reviews')).toBe('p1');
    expect(readProductId('#/products')).toBeUndefined();
  });

  it('does not register legacy discovery and market paths', () => {
    expect(resolveRoute('/discovery/trending')).toBe(NotFoundPage);
    expect(resolveRoute('/discovery')).toBe(NotFoundPage);
    for (const path of [
      '/market/overview',
      '/market/customer',
      '/market/competition',
      '/market/trend',
    ]) {
      expect(resolveRoute(path), path).toBe(NotFoundPage);
    }
  });

  it('normalizes hash paths to canonical routes', () => {
    expect(readHashPath('')).toBe('/dashboard');
    expect(readHashPath('#')).toBe('/dashboard');
    expect(readHashPath('#/')).toBe('/dashboard');
    expect(readHashPath('#/dashboard/')).toBe('/dashboard');
    expect(readHashPath('dashboard')).toBe('/dashboard');
    expect(readHashPath('#/foo')).toBe('/foo');
    expect(readHashPath('#/discovery/market?tab=trend')).toBe('/discovery/market');
  });

  it('falls back to NotFound for unmatched paths', () => {
    expect(resolveRoute(readHashPath('#/does-not-exist'))).toBe(NotFoundPage);
  });

  it('does not register the removed reports page', () => {
    expect(resolveRoute('/reports')).toBe(NotFoundPage);
  });

  it('does not register removed Agent settings paths', () => {
    for (const path of [
      '/research',
      '/research/new',
      '/research/running',
      '/research/history',
      '/settings/agent',
      '/settings/mcp-servers',
      '/settings/skills',
    ]) {
      expect(resolveRoute(path), path).toBe(NotFoundPage);
    }
    expect(resolveRoute('/settings/data-sources')).toBe(NotFoundPage);
  });
});
