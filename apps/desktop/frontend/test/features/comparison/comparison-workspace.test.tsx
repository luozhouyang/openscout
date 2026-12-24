import type { ComparisonResult, ProductSummary } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  ComparisonWorkspace,
  parseComparisonIdsFromHash,
} from '../../../src/features/comparison/comparison-workspace';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeIpcMock(path, ...args));
});

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const PRODUCTS: ProductSummary[] = [
  {
    id: 'p1',
    canonicalName: 'Alpha Mug',
    status: 'provisional',
    decision: 'undecided',
    platforms: ['etsy'],
    listingCount: 1,
    priceRanges: [{ currency: 'USD', min: 20, max: 20, count: 1 }],
    reviewCoverage: 1,
  },
  {
    id: 'p2',
    canonicalName: 'Beta Lamp',
    status: 'confirmed',
    decision: 'watch',
    platforms: ['temu'],
    listingCount: 1,
    priceRanges: [{ currency: 'USD', min: 12, max: 12, count: 1 }],
    reviewCoverage: 1,
  },
  {
    id: 'p3',
    canonicalName: 'Gamma Tray',
    status: 'provisional',
    decision: 'undecided',
    platforms: [],
    listingCount: 0,
    priceRanges: [],
    reviewCoverage: 0,
  },
];

const RESULT: ComparisonResult = {
  items: [
    {
      product: {
        id: 'p1',
        canonicalName: 'Alpha Mug',
        productType: 'physical',
        attributes: {},
        status: 'provisional',
        decision: 'undecided',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      status: 'provisional',
      decision: 'undecided',
      listingCount: 1,
      platforms: ['etsy'],
      priceRanges: [{ currency: 'USD', min: 20, max: 20, count: 1 }],
      reviewCount: 12,
      reviewCoverage: 1,
      opportunityId: 'opp1',
      opportunityName: 'Mug opportunity',
      opportunityScore: 76.3,
      coverage: 1,
      confidence: 0.8,
      missingDimensions: [],
      opportunityStatus: 'scored',
      profit: {
        scenarioId: 'sc1',
        scenarioName: 'Base case',
        currency: 'USD',
        createdAt: '2026-12-02T00:00:00.000Z',
        revenue: 30,
        totalVariableCost: 12,
        grossProfit: 18,
        netProfit: 12.5,
        grossMargin: 0.55,
        netMargin: 0.42,
        breakEvenPrice: 15,
      },
      evidenceCount: 2,
      warnings: [],
    },
    {
      product: {
        id: 'p2',
        canonicalName: 'Beta Lamp',
        productType: 'unknown',
        attributes: {},
        status: 'confirmed',
        decision: 'watch',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      status: 'confirmed',
      decision: 'watch',
      listingCount: 1,
      platforms: ['temu'],
      priceRanges: [{ currency: 'USD', min: 12, max: 12, count: 1 }],
      reviewCount: 5,
      reviewCoverage: 1,
      opportunityId: 'opp2',
      opportunityName: 'Lamp opportunity',
      opportunityScore: 62,
      coverage: 1,
      confidence: 0.7,
      missingDimensions: [],
      opportunityStatus: 'scored',
      evidenceCount: 1,
      warnings: [
        {
          code: 'no_profit_scenario',
          productId: 'p2',
          message: 'no saved profit scenario',
        },
      ],
    },
    {
      product: {
        id: 'p3',
        canonicalName: 'Gamma Tray',
        productType: 'unknown',
        attributes: {},
        status: 'provisional',
        decision: 'undecided',
        createdAt: '2026-12-01T00:00:00.000Z',
        updatedAt: '2026-12-01T00:00:00.000Z',
      },
      status: 'provisional',
      decision: 'undecided',
      listingCount: 0,
      platforms: [],
      priceRanges: [],
      reviewCoverage: 0,
      missingDimensions: ['demand', 'growth', 'competition', 'profitability', 'entryFeasibility'],
      evidenceCount: 0,
      warnings: [
        { code: 'no_listings', productId: 'p3', message: 'no listings' },
        { code: 'no_price_data', productId: 'p3', message: 'no price' },
        { code: 'no_review_data', productId: 'p3', message: 'no reviews' },
        { code: 'no_opportunity', productId: 'p3', message: 'no opportunity' },
        { code: 'no_evidence', productId: 'p3', message: 'no evidence' },
        { code: 'no_profit_scenario', productId: 'p3', message: 'no profit' },
      ],
    },
  ],
  summary: {
    productCount: 3,
    comparedDimensions: ['product', 'listings', 'pricing', 'opportunity', 'profit', 'evidence'],
    insights: [
      {
        kind: 'highest_opportunity_score',
        productId: 'p1',
        productName: 'Alpha Mug',
        value: 76.3,
      },
      {
        kind: 'highest_opportunity_coverage',
        productId: 'p1',
        productName: 'Alpha Mug',
        value: 1,
      },
      { kind: 'most_evidence', productId: 'p1', productName: 'Alpha Mug', value: 2 },
      {
        kind: 'lowest_price',
        productId: 'p2',
        productName: 'Beta Lamp',
        value: 12,
        currency: 'USD',
      },
      {
        kind: 'highest_net_margin',
        productId: 'p1',
        productName: 'Alpha Mug',
        value: 0.42,
      },
    ],
    missingData: [
      {
        productId: 'p2',
        productName: 'Beta Lamp',
        fields: ['no_profit_scenario'],
        missingDimensions: [],
      },
      {
        productId: 'p3',
        productName: 'Gamma Tray',
        fields: [
          'no_listings',
          'no_price_data',
          'no_review_data',
          'no_opportunity',
          'no_evidence',
          'no_profit_scenario',
        ],
        missingDimensions: ['demand', 'growth', 'competition', 'profitability', 'entryFeasibility'],
      },
    ],
    scope: {
      productCount: 3,
      listingCount: 2,
      evidenceCount: 3,
      platforms: ['etsy', 'temu'],
    },
  },
  warnings: [],
};

function queryResult<T>(data: T) {
  return {
    data,
    isLoading: false,
    error: null,
    refetch: vi.fn(() => Promise.resolve(undefined)),
  };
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
  invokeIpcMock.mockResolvedValue({});
  useIpcQueryMock.mockReset();
  useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    if (channel === 'products.list') {
      return queryResult({ items: PRODUCTS, total: PRODUCTS.length });
    }
    if (channel === 'comparison.compare') {
      return queryResult(RESULT);
    }
    return queryResult(undefined);
  });
  window.history.replaceState(null, '', '#/compare');
});

describe('parseComparisonIdsFromHash', () => {
  it('reads unique ids in order and caps at five', () => {
    expect(parseComparisonIdsFromHash('#/compare?ids=p1,p2,p3')).toEqual(['p1', 'p2', 'p3']);
    expect(parseComparisonIdsFromHash('#/compare?ids=p2,%20p1,p2,,p3')).toEqual(['p2', 'p1', 'p3']);
    expect(parseComparisonIdsFromHash('#/compare?ids=a,b,c,d,e,f')).toEqual([
      'a',
      'b',
      'c',
      'd',
      'e',
    ]);
    expect(parseComparisonIdsFromHash('#/compare')).toEqual([]);
  });
});

describe('ComparisonWorkspace', () => {
  it('renders a deep-linked deterministic comparison with real fields', () => {
    window.history.replaceState(null, '', '#/compare?ids=p1,p2,p3');
    render(
      <I18nProvider initialLocale="en">
        <ComparisonWorkspace />
      </I18nProvider>,
    );

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['comparison', 'compare', { productIds: ['p1', 'p2', 'p3'] }],
      expect.any(Function),
      expect.objectContaining({ enabled: true }),
    );
    expect(screen.getByRole('checkbox', { name: 'Select product Alpha Mug' })).toBeChecked();
    expect(screen.getByText('Deterministic summary')).toBeInTheDocument();
    expect(screen.getByText('Highest opportunity score: Alpha Mug (76.3)')).toBeInTheDocument();
    expect(screen.getByText('Widest opportunity coverage: Alpha Mug (100%)')).toBeInTheDocument();
    expect(screen.getByText('Most evidence: Alpha Mug (2)')).toBeInTheDocument();
    expect(screen.getByText('Lowest price: Beta Lamp (USD 12.00)')).toBeInTheDocument();
    expect(screen.getByText('Highest net margin: Alpha Mug (42%)')).toBeInTheDocument();
    expect(
      screen.getByText('Sample scope: 3 products · 2 listings · 3 evidence records'),
    ).toBeInTheDocument();
    expect(screen.getByText('Platforms: etsy, temu')).toBeInTheDocument();

    const table = screen.getByRole('table', { name: 'Product comparison table' });
    expect(table).toBeInTheDocument();
    expect(screen.getByText('Opportunity score')).toBeInTheDocument();
    expect(screen.getByText('Score 76.3')).toBeInTheDocument();
    expect(screen.getByText('Coverage 100% · Confidence 80%')).toBeInTheDocument();
    expect(screen.getByText('Net margin 42%')).toBeInTheDocument();
    expect(screen.getByText('Gross margin 55%')).toBeInTheDocument();
    expect(screen.getByText('Net profit USD 12.50')).toBeInTheDocument();
    expect(screen.getByText('Scenario: Base case')).toBeInTheDocument();
    expect(screen.getAllByText('1 listing(s)').length).toBeGreaterThan(0);
    expect(screen.getByText('Platforms: etsy')).toBeInTheDocument();
    expect(screen.getByText('USD 20.00 – 20.00')).toBeInTheDocument();
    expect(screen.getByText('USD 12.00 – 12.00')).toBeInTheDocument();
    expect(screen.getByText('12 review(s)')).toBeInTheDocument();

    const workspaceLinks = screen.getAllByRole('link', {
      name: 'Open Product Workspace for Alpha Mug',
    });
    expect(workspaceLinks.some((link) => link.getAttribute('href') === '#/products/p1')).toBe(true);
  });

  it('shows missing data as warnings without fabricating zero metrics', () => {
    window.history.replaceState(null, '', '#/compare?ids=p1,p2,p3');
    render(
      <I18nProvider initialLocale="en">
        <ComparisonWorkspace />
      </I18nProvider>,
    );

    expect(screen.getByText('Missing data')).toBeInTheDocument();
    expect(screen.getAllByText('No linked listings').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No price data').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Not linked to any opportunity').length).toBeGreaterThan(0);
    expect(screen.getAllByText('No saved profit scenario').length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        'Missing dimensions: Demand, Growth, Competition, Profitability, Entry feasibility',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No price data', { selector: 'td' })).toBeInTheDocument();
    expect(screen.queryByText(/USD 0\.00/)).not.toBeInTheDocument();
    expect(screen.queryByText('Net margin 0%')).not.toBeInTheDocument();
    expect(screen.queryByText('No opportunity score')).not.toBeInTheDocument();
  });

  it('selects 3–5 products, updates the deep link and enables comparison', async () => {
    const user = userEvent.setup();
    render(
      <I18nProvider initialLocale="en">
        <ComparisonWorkspace />
      </I18nProvider>,
    );

    expect(screen.getByText('Choose 3–5 products to compare.')).toBeInTheDocument();
    expect(screen.getByText('Not enough products selected')).toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['comparison', 'compare', { productIds: [] }],
      expect.any(Function),
      expect.objectContaining({ enabled: false }),
    );

    const compareButton = screen.getByRole('button', { name: 'Compare selected' });
    expect(compareButton).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Select product Alpha Mug' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select product Beta Lamp' }));
    expect(screen.getByText('Select 1 more product(s).')).toBeInTheDocument();
    expect(compareButton).toBeDisabled();

    await user.click(screen.getByRole('checkbox', { name: 'Select product Gamma Tray' }));
    expect(compareButton).toBeEnabled();
    await user.click(compareButton);

    expect(window.location.hash).toBe('#/compare?ids=p1,p2,p3');
    await waitFor(() => {
      const compareCalls = useIpcQueryMock.mock.calls.filter(
        (call) => call[0]?.[0] === 'comparison',
      );
      expect(
        compareCalls.some(
          (call) =>
            JSON.stringify(call[0]?.[2]) === JSON.stringify({ productIds: ['p1', 'p2', 'p3'] }) &&
            (call[2] as { enabled?: boolean } | undefined)?.enabled === true,
        ),
      ).toBe(true);
    });
    expect(screen.getByRole('table', { name: 'Product comparison table' })).toBeInTheDocument();
  });

  it('writes decisions through ProductsService.UpdateProduct', async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, '', '#/compare?ids=p1,p2,p3');
    render(
      <I18nProvider initialLocale="en">
        <ComparisonWorkspace />
      </I18nProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Set Alpha Mug to Watch' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ProductsService.UpdateProduct', {
        id: 'p1',
        decision: 'watch',
      }),
    );
    expect(await screen.findByText('Updated Alpha Mug to Watch.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Set Alpha Mug to Watch' })).toBeEnabled();
  });

  it('renders Chinese copy by default', () => {
    render(
      <I18nProvider>
        <ComparisonWorkspace />
      </I18nProvider>,
    );
    expect(screen.getByText('请选择 3–5 个商品进行对比。')).toBeInTheDocument();
    expect(screen.getByText('选择商品')).toBeInTheDocument();
    expect(screen.getByText('尚未选择足够的商品')).toBeInTheDocument();
  });
});
