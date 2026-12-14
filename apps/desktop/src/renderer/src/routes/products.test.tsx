import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../i18n';
import { ProductsPage } from './products';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));
vi.mock('../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
}));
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
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockImplementation((channel: string) => {
    if (channel === 'products.list') return queryResult({ items: [row], total: 1 });
    if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
    if (channel === 'platforms.list') return queryResult([]);
    if (channel === 'products.getReviewSummary') {
      return queryResult({
        status: 'ok',
        collectedReviewCount: 12,
        declaredReviewCount: 40,
        reviewCoverage: 0.8,
        averageRating: 4.5,
        ratingDistribution: [
          { rating: 5, count: 7 },
          { rating: 4, count: 5 },
        ],
        themes: [{ name: 'soft linen', sentiment: 'positive', count: 2, evidenceIds: ['ev1'] }],
        warnings: [],
        evidenceIds: ['ev1'],
      });
    }
    if (channel === 'products.get') {
      return queryResult({
        product: {
          id: 'p1',
          canonicalName: 'Linen tote',
          productType: 'unknown',
          attributes: {},
          status: 'provisional',
          decision: 'watch',
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
        listings: [],
        keywords: [],
        competitors: [],
        opportunities: [
          {
            productId: 'p1',
            opportunityId: 'op1',
            name: 'Linen niche',
            score: 82,
            status: 'candidate',
            origin: 'manual',
          },
        ],
        pendingMatches: [],
        summary: row,
        evidenceIds: [],
        warnings: [],
      });
    }
    if (channel === 'profit.listScenarios') {
      return queryResult([
        {
          id: 'sc1',
          productId: 'p1',
          name: 'Base case',
          input: {
            sellingPrice: 30,
            quantity: 1,
            costs: {
              currency: 'USD',
              purchaseCost: 10,
              productionCost: 0,
              packagingCost: 0,
              inboundShipping: 0,
              outboundShipping: 0,
              platformFees: 0,
              paymentFees: 0,
              advertisingCost: 0,
              refundAllowance: 0,
              taxCost: 0,
              otherCosts: 0,
            },
            feeRule: { platform: 'etsy', market: 'US', effectiveFrom: '2026-01-01T00:00:00.000Z' },
          },
          result: {
            revenue: 30,
            totalVariableCost: 10,
            grossProfit: 20,
            netProfit: 9,
            grossMargin: 0.6667,
            netMargin: 0.3,
            breakEvenPrice: 12,
          },
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ]);
    }
    return queryResult(undefined);
  });
});

describe('ProductsPage', () => {
  it('renders decision columns with formatted price and margin', () => {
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

  it('renders missing metrics as dashes instead of zero', () => {
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'products.list') {
        return queryResult({
          items: [
            {
              ...row,
              id: 'p2',
              canonicalName: 'Sparse product',
              priceRanges: [],
              reviewCount: undefined,
              reviewCoverage: 0,
              opportunityScore: undefined,
              profitMargin: undefined,
              lastSeenAt: undefined,
            },
          ],
          total: 1,
        });
      }
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
      return queryResult(undefined);
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    // Price, reviews, opportunity, margin, last seen and sellers are all absent.
    expect(screen.getAllByText('—')).toHaveLength(6);
  });

  it('shows seller display names and opens the seller drawer', async () => {
    const withSeller = {
      ...row,
      sellers: [{ id: 's1', name: 'Linen Lab', shopUrl: 'https://www.etsy.com/shop/linen-lab' }],
    };
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'products.list') return queryResult({ items: [withSeller], total: 1 });
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
      if (channel === 'sellers.get') {
        return queryResult({
          id: 's1',
          platform: 'etsy',
          externalId: 'shop-1',
          name: 'Linen Lab',
          metadata: {},
          stats: { listingCount: 12, totalReviewCount: 80, averageRating: 4.7 },
        });
      }
      return queryResult(undefined);
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.queryByText('s1')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Open seller Linen Lab' }));
    expect(await screen.findByText('4.7')).toBeInTheDocument();
    expect(screen.getByText('80')).toBeInTheDocument();
  });

  it('disables batch writes but keeps export on the archived view', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((channel: string) => {
      if (channel === 'products.list') {
        return queryResult({ items: [{ ...row, status: 'archived' }], total: 1 });
      }
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
      return queryResult(undefined);
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Archived' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Linen tote' }));

    const bulk = screen.getByRole('group', { name: 'Bulk actions' });
    expect(within(bulk).getByRole('button', { name: 'Merge selected' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Watch' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Pursue' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Export CSV' })).toBeEnabled();
  });

  it('surfaces batch action errors and keeps the selection', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(new Error('disk full'));

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Linen tote' }));
    const bulk = screen.getByRole('group', { name: 'Bulk actions' });
    expect(within(bulk).getByRole('button', { name: 'Pursue' })).toBeEnabled();
    await user.click(within(bulk).getByRole('button', { name: 'Pursue' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not update the selected products: disk full',
    );
    expect(invokeIpcMock).toHaveBeenCalledWith('products.update', {
      id: 'p1',
      decision: 'pursue',
    });
    // The failed batch keeps the selection so the user can retry.
    expect(screen.getByRole('checkbox', { name: 'Select Linen tote' })).toBeChecked();
  });

  it('opens the review summary drawer from the reviews cell and truncates the title', async () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    const title = screen.getByRole('link', { name: 'Linen tote' });
    expect(title).toHaveAttribute('href', '#/products/p1');
    expect(title.className).toContain('truncate');
    // The table has no Details column while it is still in the accessibility tree.
    expect(screen.queryByRole('columnheader', { name: 'Details' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: /View reviews for Linen tote/ }));
    expect(await screen.findByText('4.5')).toBeInTheDocument();
    expect(screen.getByText(/soft linen/)).toBeInTheDocument();
  });

  it('opens the profit and opportunity drawers from their cells', async () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'View margin for Linen tote' }));
    expect(await screen.findByText('Base case')).toBeInTheDocument();
    expect(screen.getByText('30%')).toBeInTheDocument();

    // The open sheet layers an inert region over the table, so dismiss it
    // before opening the next drawer.
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    await userEvent.click(
      await screen.findByRole('button', { name: 'View opportunity for Linen tote' }),
    );
    expect(await screen.findByText('Linen niche')).toBeInTheDocument();
  });

  it('opens the price drawer without an extra query', async () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'View price for Linen tote' }));
    // The table price cell renders the same range, so scope to the drawer.
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('USD 20.00 – 30.00')).toBeInTheDocument();
  });
});
