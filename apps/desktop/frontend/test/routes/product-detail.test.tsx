import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { chooseOption } from '../../src/test-support/select';
import { OpportunityDrawer } from '../../src/features/products/drawers/opportunity-drawer';
import { ProfitDrawer } from '../../src/features/products/drawers/profit-drawer';
import { ProductDetailPage, readProductDetailTab } from '../../src/routes/product-detail';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));
vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeIpcMock(path, ...args));
});

const detail = {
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
  summary: {
    id: 'p1',
    canonicalName: 'Linen tote',
    status: 'provisional',
    decision: 'watch',
    platforms: ['etsy'],
    listingCount: 0,
    priceRanges: [],
    reviewCoverage: 0,
  },
  evidenceIds: [],
  warnings: [],
};

beforeEach(() => {
  window.location.hash = '';
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    return channel === 'products.get'
      ? { data: detail, isLoading: false, error: null, refetch: vi.fn() }
      : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  });
});

describe('ProductDetailPage', () => {
  it('renders the product header and all ten tabs including keywords', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );
    expect(screen.getByRole('heading', { name: 'Linen tote' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Linen tote' })).toHaveClass('line-clamp-2');
    expect(screen.getByRole('link', { name: 'Open tracking' })).toHaveAttribute(
      'href',
      '#/tracking?stage=watch',
    );
    for (const tab of [
      'Overview',
      'Keywords',
      'Reviews',
      'Demand & trends',
      'Competition',
      'Customers',
      'Profit & sourcing',
      'Entry strategy',
      'Social & evidence',
      'Reports',
    ]) {
      expect(screen.getByRole('tab', { name: tab })).toBeInTheDocument();
    }
  });

  it('shows platform and sample ratings and collects reviews from one listing', async () => {
    const user = userEvent.setup();
    const listing = {
      id: 'l1',
      productId: 'p1',
      platform: 'etsy',
      externalId: 'etsy-1',
      url: 'https://www.etsy.com/listing/1',
      title: 'Linen tote',
      imageUrls: [],
      attributes: {},
      firstSeenAt: '2026-12-01T00:00:00.000Z',
      lastSeenAt: '2026-12-09T00:00:00.000Z',
    };
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.get') {
        return {
          data: { ...detail, listings: [listing] },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      if (channel === 'products.getReviewSummary') {
        return {
          data: {
            status: 'partial',
            collectedReviewCount: 2,
            declaredReviewCount: 40,
            reviewCoverage: 0.8,
            declaredAverageRating: 4.7,
            averageRating: 4.5,
            ratingDistribution: [
              { rating: 5, count: 1 },
              { rating: 4, count: 1 },
            ],
            themes: [],
            warnings: [],
            evidenceIds: [],
          },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      if (channel === 'products.getReviews') {
        return {
          data: {
            items: [
              {
                id: 'r1',
                listingId: 'l1',
                platform: 'etsy',
                listingTitle: 'Linen tote',
                listingUrl: 'https://www.etsy.com/listing/1',
                rating: 5,
                content: 'Beautiful stitching.',
                createdAt: '2026-12-01T00:00:00.000Z',
              },
            ],
            total: 1,
          },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    invokeIpcMock.mockResolvedValue({
      id: 'review-task-1',
      name: 'Reviews: Linen tote',
      status: 'running',
      input: {
        goal: 'Reviews: Linen tote',
        platforms: ['etsy'],
        mode: 'reviews',
        url: 'https://www.etsy.com/listing/1',
      },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Reviews' }));

    expect(screen.getByText('4.7')).toBeInTheDocument();
    expect(screen.getByText('4.5')).toBeInTheDocument();
    expect(screen.getByText('Beautiful stitching.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Collect reviews' }));

    expect(invokeIpcMock).toHaveBeenCalledWith('ResearchService.CollectReviews', {
      productId: 'p1',
      listingId: 'l1',
    });
  });

  it('replaces the M1 placeholder with the demand analysis tab', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Demand & trends' }));

    expect(
      screen.getByText('Scope: locally persisted data, not platform-wide totals.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Not enough data')).toBeInTheDocument();
    expect(screen.queryByText('Analysis is not wired yet')).not.toBeInTheDocument();
  });

  it('keeps product controls enabled for an active product', () => {
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Data status')).toBeEnabled();
    expect(screen.getByLabelText('Product decision')).toBeEnabled();
    expect(screen.getByLabelText('Description')).toBeEnabled();
    expect(screen.getByLabelText('Notes')).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Merge with another product' })).toBeInTheDocument();
  });

  it('disables product edits but keeps navigation for an archived product', () => {
    const archivedDetail = {
      ...detail,
      product: { ...detail.product, status: 'archived' },
    };
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'products.get'
        ? { data: archivedDetail, isLoading: false, error: null, refetch: vi.fn() }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });

    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByLabelText('Data status')).toBeDisabled();
    expect(screen.getByLabelText('Product decision')).toBeDisabled();
    expect(screen.getByLabelText('Description')).toBeDisabled();
    expect(screen.getByLabelText('Notes')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeDisabled();
    expect(
      screen.queryByRole('link', { name: 'Merge with another product' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to products' })).toHaveAttribute(
      'href',
      '#/products',
    );
  });

  it('shows the period selector only on the demand tab', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="p1" />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Demand & trends' }));
    expect(screen.getByRole('group', { name: 'Period' })).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Competition' }));
    expect(screen.queryByRole('group', { name: 'Period' })).not.toBeInTheDocument();
  });

  it('renders the keywords tab with grouped product keywords', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.get') {
        return { data: detail, isLoading: false, error: null, refetch: vi.fn() };
      }
      if (channel === 'keywords.getProductKeywords') {
        return {
          data: {
            productId: 'p1',
            keywords: [
              {
                keywordId: 'k1',
                term: 'linen tote',
                sourceKind: 'search_query',
                status: 'confirmed',
                latestSearchVolume: 1200,
              },
            ],
            observed: [],
          },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en">
          <ProductDetailPage productId="p1" />
        </I18nProvider>
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('tab', { name: 'Keywords' }));

    expect(screen.getByText('Source search terms')).toBeInTheDocument();
    expect(screen.getByText('linen tote')).toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['keywords', 'getProductKeywords', { productId: 'p1' }],
      expect.any(Function),
    );
  });

  it('shows an honest missing state when the product does not exist', () => {
    useIpcQueryMock.mockImplementation(() => ({
      data: undefined,
      isLoading: false,
      error: new Error('PRODUCT_NOT_FOUND'),
      refetch: vi.fn(),
    }));
    render(
      <I18nProvider initialLocale="en">
        <ProductDetailPage productId="missing" />
      </I18nProvider>,
    );
    expect(screen.getByText('Product not found')).toBeInTheDocument();
  });
});

function listing(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1',
    productId: 'p1',
    platform: 'etsy',
    marketId: 'US',
    externalId: 'etsy-1',
    url: 'https://www.etsy.com/listing/1',
    title: 'Linen tote',
    price: 24,
    currency: 'USD',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

const QUOTE = {
  id: 'q1',
  supplierId: 's1',
  productId: 'p1',
  unitPrice: 8.5,
  currency: 'USD',
  minimumOrderQuantity: 100,
  verifiedAt: '2026-12-01T00:00:00.000Z',
  evidenceId: 'ev-q',
};

function renderDetail(): void {
  render(
    <I18nProvider initialLocale="en">
      <ProductDetailPage productId="p1" />
    </I18nProvider>,
  );
}

describe('product detail profit tab', () => {
  it('reads the tab from the hash and falls back to overview', () => {
    expect(readProductDetailTab('#/products/p1?tab=profit')).toBe('profit');
    expect(readProductDetailTab('#/products/p1?tab=entry')).toBe('entry');
    expect(readProductDetailTab('#/products/p1?tab=keywords')).toBe('keywords');
    expect(readProductDetailTab('#/products/p1?tab=unknown')).toBe('overview');
    expect(readProductDetailTab('#/products/p1')).toBe('overview');
    expect(readProductDetailTab('')).toBe('overview');
  });

  it('opens the profit tab from the ?tab=profit deep link', () => {
    window.location.hash = '#/products/p1?tab=profit';
    renderDetail();

    expect(screen.getByRole('tab', { name: 'Profit & sourcing' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.getByLabelText('Purchase cost')).toBeInTheDocument();
  });

  it('falls back to the overview tab for an unknown tab parameter', () => {
    window.location.hash = '#/products/p1?tab=unknown';
    renderDetail();

    expect(screen.getByRole('tab', { name: 'Overview' })).toHaveAttribute('aria-selected', 'true');
  });

  it('shows an unmeasured profit state instead of a zero margin', async () => {
    const user = userEvent.setup();
    renderDetail();

    await user.click(screen.getByRole('tab', { name: 'Profit & sourcing' }));

    expect(screen.getByText('No saved profit scenario yet')).toBeInTheDocument();
    expect(
      screen.getByText(/Fill in the price and costs in the calculator below/),
    ).toBeInTheDocument();
    expect(screen.queryByText('0.0%')).not.toBeInTheDocument();
  });

  it('hides the unmeasured state once a saved margin exists', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'products.get'
        ? {
            data: { ...detail, summary: { ...detail.summary, profitMargin: 0.32 } },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    renderDetail();

    await user.click(screen.getByRole('tab', { name: 'Profit & sourcing' }));

    expect(screen.queryByText('No saved profit scenario yet')).not.toBeInTheDocument();
  });

  it('derives profit defaults from the same primary listing', async () => {
    const user = userEvent.setup();
    const newer = listing({
      id: 'l2',
      platform: 'temu',
      marketId: 'DE',
      currency: 'EUR',
      price: 40,
      firstSeenAt: '2026-12-05T00:00:00.000Z',
    });
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'products.get'
        ? {
            data: { ...detail, listings: [newer, listing()] },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    renderDetail();

    await user.click(screen.getByRole('tab', { name: 'Profit & sourcing' }));

    expect(screen.getByLabelText('Selling price')).toHaveValue(24);
    expect(screen.getByLabelText('Currency')).toHaveValue('USD');
    expect(screen.getByLabelText('Platform')).toHaveTextContent('Etsy');
    expect(screen.getByLabelText('Market')).toHaveTextContent('United States');
    expect(screen.getByLabelText('Purchase cost')).toHaveValue(null);
  });

  it('falls back to the price-range currency when no listing exists', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'products.get'
        ? {
            data: {
              ...detail,
              summary: {
                ...detail.summary,
                priceRanges: [{ currency: 'CAD', min: 20, max: 30, count: 2 }],
              },
            },
            isLoading: false,
            error: null,
            refetch: vi.fn(),
          }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    renderDetail();

    await user.click(screen.getByRole('tab', { name: 'Profit & sourcing' }));

    expect(screen.getByLabelText('Currency')).toHaveValue('CAD');
    expect(screen.getByLabelText('Selling price')).toHaveValue(null);
    expect(screen.getByText('Select platform')).toBeInTheDocument();
  });

  it('fills the calculator from a product quote action', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.get') {
        return {
          data: { ...detail, listings: [listing()] },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      if (channel === 'sourcing.getQuotes') {
        return { data: [QUOTE], isLoading: false, error: null, refetch: vi.fn() };
      }
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    renderDetail();

    await user.click(screen.getByRole('tab', { name: 'Profit & sourcing' }));
    await user.click(screen.getByRole('button', { name: 'Use quote from s1' }));

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    expect(screen.getByText(/MOQ 100/)).toBeInTheDocument();
  });

  it('re-applies the quote when the user clicks use quote again after a manual edit', async () => {
    const user = userEvent.setup();
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      if (channel === 'products.get') {
        return {
          data: { ...detail, listings: [listing()] },
          isLoading: false,
          error: null,
          refetch: vi.fn(),
        };
      }
      if (channel === 'sourcing.getQuotes') {
        return { data: [QUOTE], isLoading: false, error: null, refetch: vi.fn() };
      }
      return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    renderDetail();

    await user.click(screen.getByRole('tab', { name: 'Profit & sourcing' }));
    await user.click(screen.getByRole('button', { name: 'Use quote from s1' }));
    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);

    await user.clear(screen.getByLabelText('Purchase cost'));
    await user.type(screen.getByLabelText('Purchase cost'), '9');
    await user.click(screen.getByRole('button', { name: 'Use quote from s1' }));

    expect(screen.getByLabelText('Purchase cost')).toHaveValue(8.5);
    expect(screen.getByText(/MOQ 100/)).toBeInTheDocument();
  });

  it('saves product scenarios with the productId and refreshes the detail', async () => {
    const user = userEvent.setup();
    const refetch = vi.fn();
    invokeIpcMock.mockResolvedValue({
      id: 'scenario-1',
      productId: 'p1',
      name: 'Base',
      input: {
        sellingPrice: 24,
        quantity: 1,
        costs: {
          purchaseCost: 4,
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
          currency: 'USD',
        },
        feeRule: { platform: 'etsy', market: 'US', effectiveFrom: '2026-12-01T00:00:00.000Z' },
      },
      result: {
        revenue: 24,
        totalVariableCost: 4,
        grossProfit: 20,
        netProfit: 20,
        grossMargin: 0.83,
        netMargin: 0.83,
        breakEvenPrice: 4,
      },
      createdAt: '2026-12-08T00:00:00.000Z',
    });
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'products.get'
        ? { data: detail, isLoading: false, error: null, refetch }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    window.location.hash = '#/products/p1?tab=profit';
    renderDetail();

    await user.type(screen.getByLabelText('Selling price'), '24');
    await user.type(screen.getByLabelText('Purchase cost'), '4');
    await chooseOption(user, screen.getByLabelText('Platform'), 'Etsy');
    await chooseOption(user, screen.getByLabelText('Market'), 'United States');
    await user.type(screen.getByLabelText('Scenario name'), 'Base');
    await user.click(screen.getByRole('button', { name: 'Save scenario' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith(
        'ProfitService.SaveScenario',
        expect.objectContaining({ productId: 'p1' }),
      );
    });
    await waitFor(() => {
      expect(refetch).toHaveBeenCalled();
    });
  });
});

describe('product drawer empty-state CTAs', () => {
  it('links the opportunity drawer empty state to discovery opportunities', () => {
    render(
      <I18nProvider initialLocale="en">
        <OpportunityDrawer productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByText('Unrated')).toBeInTheDocument();
    expect(screen.getByText('No linked opportunities')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'View opportunities' });
    expect(link).toHaveAttribute('href', '#/discovery/opportunities');
  });

  it('links the profit drawer empty state to the product profit tab', () => {
    useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
      const channel = [queryKey[0], queryKey[1]].join('.');
      return channel === 'profit.listScenarios'
        ? { data: [], isLoading: false, error: null, refetch: vi.fn() }
        : { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    });
    render(
      <I18nProvider initialLocale="en">
        <ProfitDrawer productId="p1" />
      </I18nProvider>,
    );

    expect(screen.getByText('No profit scenarios')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Measure profit' });
    expect(link).toHaveAttribute('href', '#/products/p1?tab=profit');
  });
});
