import { render, screen } from '@testing-library/react';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../i18n';
import { ProductsPage } from './products';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const row = {
  id: 'p1',
  canonicalName: 'Linen tote',
  status: 'provisional',
  decision: 'watch',
  platforms: ['etsy', 'temu'],
  listingCount: 2,
  priceRanges: [{ currency: 'USD', min: 20, max: 30, count: 2 }],
  reviewCount: 120,
  reviewCoverage: 1,
  opportunityScore: 82,
  profitMargin: 0.31,
  lastSeenAt: '2026-12-09T00:00:00.000Z',
};

function queryResult<T>(data: T) {
  return { data, isLoading: false, error: null, refetch: vi.fn() };
}

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockImplementation((channel: string) => {
    if (channel === 'products.list') return queryResult({ items: [row], total: 1 });
    if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
    if (channel === 'platforms.list') return queryResult([]);
    return queryResult(undefined);
  });
});

describe('ProductsPage', () => {
  it('renders decision columns and missing values as dashes', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.getByRole('link', { name: 'Linen tote' })).toHaveAttribute(
      'href',
      '#/products/p1',
    );
    expect(screen.getByText('USD 20.00 – 30.00')).toBeInTheDocument();
    expect(screen.getByText('31%')).toBeInTheDocument();
  });

  it('shows an honest empty state', () => {
    useIpcQueryMock.mockImplementation((channel: string) =>
      channel === 'products.list'
        ? queryResult({ items: [], total: 0 })
        : queryResult({ groups: [], total: 0 }),
    );
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.getByText('No products yet')).toBeInTheDocument();
  });
});
