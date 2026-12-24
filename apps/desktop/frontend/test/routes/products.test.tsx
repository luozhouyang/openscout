import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ProductsPage } from '../../src/routes/products';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));
vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeIpcMock(path, ...args));
});

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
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
  averageRating: 4.6,
  ratingCoverage: 1,
  keywords: [{ keywordId: 'k1', term: 'linen tote', status: 'confirmed' }],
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
  useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    if (channel === 'products.list') return queryResult({ items: [row], total: 1 });
    if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
    if (channel === 'platforms.list') return queryResult([]);
    if (channel === 'products.listKeywordFacets') {
      return queryResult([{ keywordId: 'k1', term: 'linen tote', productCount: 1 }]);
    }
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
            feeRule: {
              platformId: 'etsy',
              marketId: 'US',
              effectiveFrom: '2026-01-01T00:00:00.000Z',
            },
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
  it('defaults to the inbox (undecided) view and links to tracking', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.getByRole('tab', { name: 'To evaluate' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.queryByRole('tab', { name: 'Watch' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Pursue' })).not.toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      [
        'products',
        'list',
        expect.objectContaining({ decision: 'undecided', limit: 50, offset: 0 }),
      ],
      expect.any(Function),
      expect.anything(),
    );
    expect(screen.getByRole('link', { name: 'Open tracking' })).toHaveAttribute(
      'href',
      '#/tracking?stage=watch',
    );
  });

  it.each([
    ['watch', '#/tracking?stage=watch'],
    ['pursue', '#/tracking?stage=pursue'],
  ])('redirects the legacy %s product view to tracking', async (view, target) => {
    window.location.hash = `#/products?view=${view}`;
    try {
      const { container } = render(
        <I18nProvider initialLocale="en">
          <ProductsPage />
        </I18nProvider>,
      );
      await waitFor(() => {
        expect(window.location.hash).toBe(target);
      });
      expect(container).toBeEmptyDOMElement();
    } finally {
      window.location.hash = '';
    }
  });

  it('falls back to the inbox view for an unknown view parameter', () => {
    window.location.hash = '#/products?view=unknown';
    try {
      render(
        <I18nProvider initialLocale="en">
          <ProductsPage />
        </I18nProvider>,
      );
      expect(screen.getByRole('tab', { name: 'To evaluate' })).toHaveAttribute(
        'aria-selected',
        'true',
      );
      const listCalls = useIpcQueryMock.mock.calls.filter(
        ([queryKey]) =>
          Array.isArray(queryKey) && queryKey[0] === 'products' && queryKey[1] === 'list',
      );
      expect(listCalls.length).toBeGreaterThan(0);
      for (const [queryKey] of listCalls) {
        expect((queryKey as readonly unknown[])[2]).toMatchObject({ decision: 'undecided' });
      }
    } finally {
      window.location.hash = '';
    }
  });

  it('shows the keyword backfill alert when there are no keyword facets', () => {
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.list') return queryResult({ items: [row], total: 1 });
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
      if (channel === 'products.listKeywordFacets') return queryResult([]);
      return queryResult(undefined);
    });
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.getByRole('button', { name: 'Preview backfill' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Execute backfill' })).toBeDisabled();
  });

  it('hides the keyword backfill alert when keyword facets exist', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Preview backfill' })).not.toBeInTheDocument();
  });

  it('renders decision columns without uncomputed opportunity and margin columns', () => {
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
    expect(screen.queryByRole('columnheader', { name: 'Opportunity' })).not.toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Margin' })).not.toBeInTheDocument();
    expect(screen.queryByText('82')).not.toBeInTheDocument();
    expect(screen.queryByText('31%')).not.toBeInTheDocument();
  });

  it('shows the decision badge under the product name and hides the separate status column', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.queryByRole('columnheader', { name: 'Status' })).not.toBeInTheDocument();
    // Scope to the product row: the same labels also appear in the view navigation.
    const productRow = screen.getByRole('link', { name: 'Linen tote' }).closest('tr');
    if (productRow === null) throw new Error('product row not found');
    expect(within(productRow).getByText('Watch')).toBeInTheDocument();
    expect(within(productRow).getByText('Needs verification')).toBeInTheDocument();
  });

  it('shows only the decision badge for a confirmed product', () => {
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.list') {
        return queryResult({ items: [{ ...row, status: 'confirmed' }], total: 1 });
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

    const productRow = screen.getByRole('link', { name: 'Linen tote' }).closest('tr');
    if (productRow === null) throw new Error('product row not found');
    expect(within(productRow).getByText('Watch')).toBeInTheDocument();
    expect(within(productRow).queryByText('Needs verification')).not.toBeInTheDocument();
  });

  it('links to the collected-listings page from the product header', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.getByRole('link', { name: 'Collected listings' })).toHaveAttribute(
      'href',
      '#/listings',
    );
  });

  it('pages the product table and keeps the offset in the query', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.list') return queryResult({ items: [row], total: 120 });
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
      if (channel === 'products.listKeywordFacets') return queryResult([]);
      return queryResult(undefined);
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    expect(screen.getByText('Rows 1–1 of 120')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next page' }));

    await waitFor(() => {
      expect(useIpcQueryMock).toHaveBeenCalledWith(
        ['products', 'list', expect.objectContaining({ limit: 50, offset: 50 })],
        expect.any(Function),
        expect.anything(),
      );
    });
    expect(screen.getByRole('button', { name: 'Page 2' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('Rows 51–51 of 120')).toBeInTheDocument();
  });

  it('shows an honest empty state', () => {
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'products.list'
        ? queryResult({ items: [], total: 0 })
        : queryResult({ groups: [], total: 0 });
    });
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    expect(screen.getByText('No products yet')).toBeInTheDocument();
  });

  it('renders missing metrics honestly instead of zero', () => {
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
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
              averageRating: undefined,
              keywords: [],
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

    // Price, reviews, last seen and sellers are absent; the removed score/margin columns
    // must not leak an Unrated or Not measured placeholder back into the table.
    expect(screen.getAllByText('—')).toHaveLength(4);
    expect(screen.queryByText('Unrated')).not.toBeInTheDocument();
    expect(screen.queryByText('Not measured')).not.toBeInTheDocument();
  });

  it('shows seller display names and opens the seller drawer', async () => {
    const withSeller = {
      ...row,
      sellers: [{ id: 's1', name: 'Linen Lab', shopUrl: 'https://www.etsy.com/shop/linen-lab' }],
    };
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.list') return queryResult({ items: [withSeller], total: 1 });
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
      if (channel === 'sellers.get') {
        return queryResult({
          id: 's1',
          platformId: 'etsy',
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
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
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

    await user.click(screen.getByRole('tab', { name: 'Archived' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Linen tote' }));

    const bulk = screen.getByRole('group', { name: 'Bulk actions' });
    expect(within(bulk).getByRole('button', { name: 'Merge selected' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Watch' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Pursue' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(within(bulk).getByRole('button', { name: 'Delete selected' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
  });

  it('confirms a row deletion before physically deleting the product', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({ deleted: true });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Delete product Linen tote' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Permanently delete?')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalledWith(
      'ProductsService.DeleteProduct',
      expect.anything(),
    );

    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('ProductsService.DeleteProduct', { id: 'p1' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('cancels a row deletion without calling the IPC', async () => {
    const user = userEvent.setup();

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Delete product Linen tote' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(invokeIpcMock).not.toHaveBeenCalledWith(
      'ProductsService.DeleteProduct',
      expect.anything(),
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('deletes the selected products from the bulk bar', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({ deleted: true });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Linen tote' }));
    const bulk = screen.getByRole('group', { name: 'Bulk actions' });
    await user.click(within(bulk).getByRole('button', { name: 'Delete selected' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/permanently deletes/i)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('ProductsService.DeleteProduct', { id: 'p1' });
    });
  });

  it('surfaces delete failures and closes the confirmation', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockRejectedValue(new Error('database locked'));

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Delete product Linen tote' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Delete permanently' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not delete the selected products: database locked',
    );
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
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
    expect(invokeIpcMock).toHaveBeenCalledWith('ProductsService.UpdateProduct', {
      id: 'p1',
      decision: 'pursue',
    });
    // The failed batch keeps the selection so the user can retry.
    expect(screen.getByRole('checkbox', { name: 'Select Linen tote' })).toBeChecked();
  });

  it('shows a tracking feedback link after adding a decision', async () => {
    const user = userEvent.setup();
    invokeIpcMock.mockResolvedValue({});
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );
    await user.click(screen.getByRole('checkbox', { name: 'Select Linen tote' }));
    const bulk = screen.getByRole('group', { name: 'Bulk actions' });
    await user.click(within(bulk).getByRole('button', { name: 'Watch' }));
    const feedback = await screen.findByRole('alert');
    expect(within(feedback).getByText('Added to tracking')).toBeInTheDocument();
    expect(within(feedback).getByRole('link', { name: 'Open tracking' })).toHaveAttribute(
      'href',
      '#/tracking?stage=watch',
    );
  });

  it('shows the keyword chip and declared rating, and filters by the chip', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    expect(screen.getByRole('button', { name: 'Filter by keyword "linen tote"' })).toHaveAttribute(
      'title',
      'Confirmed keyword',
    );
    expect(screen.getByRole('button', { name: /4.6 ★/ })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Filter by keyword "linen tote"' }));
    await waitFor(() => {
      expect(useIpcQueryMock).toHaveBeenCalledWith(
        ['products', 'list', expect.objectContaining({ keywordId: 'k1' })],
        expect.any(Function),
        expect.anything(),
      );
    });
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

  it('opens the listings drawer and groups listings by platform', async () => {
    const listing = (overrides: Record<string, unknown>) => ({
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-01T00:00:00.000Z',
      ...overrides,
    });
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.list') return queryResult({ items: [row], total: 1 });
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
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
          listings: [
            listing({
              id: 'l1',
              platformId: 'etsy',
              externalId: 'etsy-1',
              url: 'https://www.etsy.com/listing/1',
              title: 'Linen bag one',
              price: 12.5,
              currency: 'USD',
              seller: { id: 's1', name: 'Linen Studio' },
            }),
            listing({
              id: 'l2',
              platformId: 'etsy',
              externalId: 'etsy-2',
              url: 'https://www.etsy.com/listing/2',
              title: 'Linen bag two',
              price: 20,
              currency: 'USD',
              seller: { id: 's2', shopUrl: 'https://www.etsy.com/shop/LinenShop' },
            }),
            listing({
              id: 'l3',
              platformId: 'temu',
              externalId: 'temu-1',
              url: 'https://www.temu.com/listing/3',
              title: 'Temu tote',
              price: 9.99,
              currency: 'USD',
            }),
          ],
          keywords: [],
          competitors: [],
          opportunities: [],
          pendingMatches: [],
          summary: row,
          evidenceIds: [],
          warnings: [],
        });
      }
      return queryResult(undefined);
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'View listings for Linen tote' }));
    const dialog = await screen.findByRole('dialog');

    // Grouped by platform with counts: two on etsy, one on temu.
    expect(within(dialog).getByText('etsy · 2 listings')).toBeInTheDocument();
    expect(within(dialog).getByText('temu · 1 listings')).toBeInTheDocument();

    // Titles, prices and seller names.
    expect(within(dialog).getByText('Linen bag one')).toBeInTheDocument();
    expect(within(dialog).getByText('Linen bag two')).toBeInTheDocument();
    expect(within(dialog).getByText('Temu tote')).toBeInTheDocument();
    expect(within(dialog).getByText('USD 12.50')).toBeInTheDocument();
    expect(within(dialog).getByText('USD 20.00')).toBeInTheDocument();
    expect(within(dialog).getByText('USD 9.99')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Linen Studio' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'LinenShop' })).toBeInTheDocument();
  });

  it('shows an honest empty state in the listings drawer', async () => {
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.list') return queryResult({ items: [row], total: 1 });
      if (channel === 'products.listMatches') return queryResult({ groups: [], total: 0 });
      if (channel === 'platforms.list') return queryResult([]);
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
          opportunities: [],
          pendingMatches: [],
          summary: row,
          evidenceIds: [],
          warnings: [],
        });
      }
      if (channel === 'profit.listScenarios') return queryResult([]);
      return queryResult(undefined);
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductsPage />
      </I18nProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'View listings for Linen tote' }));
    expect(await screen.findByText('No linked listings')).toBeInTheDocument();
  });
});
