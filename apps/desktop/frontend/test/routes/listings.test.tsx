import type { ListingsListResult, ProductListing } from '@openscout/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ListingsPanel } from '../../src/routes/listings';

const { useIpcQueryMock, invokeBindingMock, openUrlMock, eventsOnMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeBindingMock: vi.fn(),
  openUrlMock: vi.fn(),
  eventsOnMock: vi.fn(() => vi.fn()),
}));

vi.mock('@wailsio/runtime', () => ({
  Browser: { OpenURL: openUrlMock },
  Events: { On: eventsOnMock },
}));

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeBindingMock(path, ...args));
});

const PLATFORM_OPTIONS = [
  { id: 'etsy', displayName: 'Etsy', count: 2 },
  { id: 'temu', displayName: 'Temu', count: 0 },
];

function mockByChannel(impl: (channel: string) => unknown): void {
  useIpcQueryMock.mockImplementation((queryKey: unknown[]) =>
    impl([queryKey[0], queryKey[1]].join('.')),
  );
}

function listing(overrides: Partial<ProductListing> = {}): ProductListing {
  return {
    id: 'listing-1',
    platformId: 'etsy',
    externalId: '8123456001',
    url: 'https://www.etsy.com/listing/8123456001',
    title: 'Linen wall art print',
    price: 24.5,
    currency: 'USD',
    sellerId: 'seller-1',
    imageUrls: ['https://img.example/mug.jpg'],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

function queryResult<T>(data: T, error: Error | null = null) {
  return { data, isLoading: false, error, refetch: vi.fn() };
}

function renderPage(locale: 'en' | 'zh-CN' = 'en') {
  return render(
    <I18nProvider initialLocale={locale}>
      <ListingsPanel />
    </I18nProvider>,
  );
}

function mockListings(overrides: Partial<ProductListing> = {}): void {
  mockByChannel((channel) => {
    if (channel === 'listings.platforms') {
      return queryResult(PLATFORM_OPTIONS);
    }
    if (channel === 'listings.list') {
      return queryResult<ListingsListResult>({ items: [listing(overrides)], total: 1 });
    }
    return queryResult(undefined);
  });
}

/** Read a `<dt>/<dd>` metric value from the seller drawer. */
function sellerMetric(dialog: HTMLElement, label: string): string {
  const dt = within(dialog).getByText(label);
  return dt.parentElement?.querySelector('dd')?.textContent ?? '';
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
  invokeBindingMock.mockReset();
  openUrlMock.mockReset();
  mockByChannel((channel) => {
    switch (channel) {
      case 'listings.platforms':
        return queryResult(PLATFORM_OPTIONS);
      case 'listings.list':
        return queryResult<ListingsListResult>({ items: [listing()], total: 1 });
      default:
        return queryResult(undefined);
    }
  });
});

describe('ListingsPanel', () => {
  it('renders collected rows with a thumbnail and the platform display name', () => {
    const { container } = renderPage();

    expect(screen.getByRole('button', { name: 'Linen wall art print' })).toBeInTheDocument();
    expect(screen.getByText('Etsy')).toBeInTheDocument();
    expect(screen.getByText('USD 24.50')).toBeInTheDocument();
    expect(screen.getByText('1 listings')).toBeInTheDocument();
    expect(container.querySelector('img')).toHaveAttribute('src', 'https://img.example/mug.jpg');
  });

  it('opens the product detail drawer from the row title', async () => {
    const user = userEvent.setup();
    mockListings({
      description: 'Handmade stoneware mug with a matte glaze.',
      marketId: 'SG',
      category: 'Mugs',
      attributes: { material: 'ceramic', capacity: '350ml' },
      seller: { id: 'seller-1', name: 'Linen Studio' },
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Linen wall art print' }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('heading', { name: 'Product details' })).toBeInTheDocument();
    expect(
      within(dialog).getByText('Handmade stoneware mug with a matte glaze.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByText('SG')).toBeInTheDocument();
    expect(within(dialog).getByText('ceramic')).toBeInTheDocument();
    expect(within(dialog).getByText('350ml')).toBeInTheDocument();
    expect(within(dialog).getByText('Linen Studio')).toBeInTheDocument();
    expect(
      screen.getByText('https://www.etsy.com/listing/8123456001', { selector: 'span' }),
    ).toBeInTheDocument();

    await user.click(within(dialog).getByRole('button', { name: 'Open Linen wall art print' }));
    expect(openUrlMock).toHaveBeenCalledWith('https://www.etsy.com/listing/8123456001');
  });

  it('shows ratings, source-labelled distribution, aspects and review entries in the listing drawer', async () => {
    const user = userEvent.setup();
    mockByChannel((channel) => {
      if (channel === 'listings.platforms') return queryResult(PLATFORM_OPTIONS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({ items: [listing()], total: 1 });
      }
      if (channel === 'listings.reviewSummary') {
        return queryResult({
          status: 'partial',
          collectedReviewCount: 2,
          declaredReviewCount: 13,
          reviewCoverage: 0.8,
          declaredAverageRating: 4.8,
          averageRating: 4.5,
          ratingDistribution: [
            { rating: 5, count: 1, ratio: 0.5 },
            { rating: 4, count: 1, ratio: 0.5 },
          ],
          declaredRatingDistribution: [
            { rating: 5, ratio: 0.8, count: 10 },
            { rating: 4, ratio: 0.2 },
          ],
          aspects: [],
          analysis: {
            status: 'idle',
            analyzedReviews: 0,
            totalReviews: 0,
            pendingLlmReviews: 0,
            method: 'rule',
            llmStatus: 'not_needed',
            warnings: [],
          },
          themes: [],
          warnings: [],
          evidenceIds: [],
        });
      }
      if (channel === 'listings.reviews') {
        return queryResult({
          items: [
            {
              id: 'r1',
              listingId: 'listing-1',
              platformId: 'etsy',
              listingTitle: 'Linen wall art print',
              listingUrl: 'https://www.etsy.com/listing/8123456001',
              rating: 5,
              content: 'Soft linen tote bag',
              createdAt: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 2,
        });
      }
      return queryResult(undefined);
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Linen wall art print' }));
    const dialog = await screen.findByRole('dialog');

    expect(await within(dialog).findByText('Ratings and reviews')).toBeInTheDocument();
    expect(within(dialog).getByText('Source: platform page')).toBeInTheDocument();
    expect(within(dialog).getByText('80% · 10')).toBeInTheDocument();
    expect(within(dialog).getByText('Most mentioned by buyers')).toBeInTheDocument();
    expect(within(dialog).getByText('No repeatable review aspects yet')).toBeInTheDocument();
    expect(within(dialog).getByText('Recent reviews')).toBeInTheDocument();
    expect(within(dialog).getByText('Showing the latest 1 of 2')).toBeInTheDocument();
    expect(within(dialog).getByText('Soft linen tote bag')).toBeInTheDocument();
    expect(sellerMetric(dialog, 'Platform rating')).toBe('4.8');
    expect(sellerMetric(dialog, 'Declared reviews')).toBe('13');
    expect(sellerMetric(dialog, 'Sample rating')).toBe('4.5');
    expect(sellerMetric(dialog, 'Collected reviews')).toBe('2');
  });

  it('falls back to the sample distribution and can collect reviews for a standalone listing', async () => {
    const user = userEvent.setup();
    invokeBindingMock.mockResolvedValue({
      id: 'review-task-1',
      name: 'Reviews: Linen wall art print',
      status: 'running',
      input: {
        goal: 'Reviews: Linen wall art print',
        platforms: ['etsy'],
        mode: 'reviews',
        url: 'https://www.etsy.com/listing/8123456001',
      },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    mockByChannel((channel) => {
      if (channel === 'listings.platforms') return queryResult(PLATFORM_OPTIONS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({ items: [listing()], total: 1 });
      }
      if (channel === 'listings.reviewSummary') {
        return queryResult({
          status: 'partial',
          collectedReviewCount: 2,
          reviewCoverage: 0,
          averageRating: 4.5,
          ratingDistribution: [
            { rating: 5, count: 1 },
            { rating: 4, count: 1 },
          ],
          aspects: [],
          analysis: {
            status: 'idle',
            analyzedReviews: 0,
            totalReviews: 0,
            pendingLlmReviews: 0,
            method: 'rule',
            llmStatus: 'not_needed',
            warnings: [],
          },
          themes: [],
          warnings: [],
          evidenceIds: [],
        });
      }
      if (channel === 'listings.reviews') {
        return queryResult({ items: [], total: 0 });
      }
      return queryResult(undefined);
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Linen wall art print' }));
    const dialog = await screen.findByRole('dialog');

    expect(await within(dialog).findByText('Source: collected sample')).toBeInTheDocument();
    expect(within(dialog).queryByText('Source: platform page')).not.toBeInTheDocument();

    invokeBindingMock.mockResolvedValue({
      status: 'queued',
      analyzedReviews: 0,
      totalReviews: 2,
      pendingLlmReviews: 0,
      method: 'rule',
      llmStatus: 'pending',
      warnings: [],
    });
    await user.click(within(dialog).getByRole('button', { name: 'Analyze reviews' }));
    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('ListingsService.AnalyzeReviews', {
        listingId: 'listing-1',
        retryFailed: false,
      });
    });
    invokeBindingMock.mockResolvedValue({
      id: 'review-task-1',
      name: 'Reviews: Linen wall art print',
      status: 'running',
      input: {
        goal: 'Reviews: Linen wall art print',
        platforms: ['etsy'],
        mode: 'reviews',
        url: 'https://www.etsy.com/listing/8123456001',
      },
      platforms: ['etsy'],
      progress: 0,
      createdAt: '2026-12-01T00:00:00.000Z',
    });
    await user.click(within(dialog).getByRole('button', { name: 'Collect reviews' }));
    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('TaskService.CollectListingReviews', {
        listingId: 'listing-1',
      });
    });
    expect(
      await within(dialog).findByText(
        'Review collection task review-task-1 started; this panel refreshes when it finishes.',
      ),
    ).toBeInTheDocument();
  });

  it('opens the source page externally from the Open action', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Open Linen wall art print' }));

    expect(openUrlMock).toHaveBeenCalledTimes(1);
    expect(openUrlMock).toHaveBeenCalledWith('https://www.etsy.com/listing/8123456001');
  });

  it('truncates long product titles with an ellipsis while keeping the full title in the tooltip', () => {
    const longTitle = 'Handmade ceramic mug '.repeat(10).trim();
    mockListings({ title: longTitle });
    renderPage();

    const titleButton = screen.getByTitle(longTitle);
    expect(titleButton).toHaveAttribute('aria-haspopup', 'dialog');
    expect(titleButton.textContent).toHaveLength(80);
    expect(titleButton.textContent?.endsWith('…')).toBe(true);
  });

  it('loads real platform filter options from persisted listings', () => {
    mockListings();
    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith(['listings', 'platforms'], expect.any(Function));
  });

  it('shows localized platform labels on the trigger and after selecting an option', async () => {
    const user = userEvent.setup();
    mockListings();
    renderPage('zh-CN');

    const trigger = screen.getByRole('combobox', { name: '平台' });
    expect(trigger).toHaveTextContent('全部平台');
    await user.click(trigger);
    expect(await screen.findByRole('option', { name: '全部平台' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Etsy (2)' }));
    expect(trigger).toHaveTextContent('Etsy (2)');
  });

  it('selects one or all rows and deletes the selection after confirmation', async () => {
    const user = userEvent.setup();
    invokeBindingMock.mockResolvedValue({ deleted: 2 });
    const first = listing();
    const second = listing({
      id: 'listing-2',
      externalId: '8123456002',
      title: 'Second mug',
      url: 'https://www.etsy.com/listing/8123456002',
    });
    mockByChannel((channel) =>
      channel === 'listings.platforms'
        ? queryResult(PLATFORM_OPTIONS)
        : queryResult<ListingsListResult>({ items: [first, second], total: 2 }),
    );
    renderPage();

    await user.click(screen.getByRole('checkbox', { name: 'Select Linen wall art print' }));
    expect(screen.getByRole('toolbar', { name: 'Bulk actions' })).toBeInTheDocument();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select all listings' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/2 selected listings/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('ListingsService.Delete', {
        ids: ['listing-1', 'listing-2'],
      });
    });
  });

  it('opens the seller drawer from the joined seller name', async () => {
    const user = userEvent.setup();
    mockByChannel((channel) => {
      if (channel === 'listings.platforms') return queryResult(PLATFORM_OPTIONS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({
          items: [
            listing({
              seller: {
                id: 'seller-1',
                name: 'Linen Studio',
                shopUrl: 'https://www.etsy.com/shop/LinenStudio',
              },
            }),
          ],
          total: 1,
        });
      }
      if (channel === 'sellers.get') {
        return queryResult({
          id: 'seller-1',
          platformId: 'etsy',
          externalId: 'shop-1',
          name: 'Linen Studio',
          shopUrl: 'https://www.etsy.com/shop/LinenStudio',
          metadata: {},
          stats: { listingCount: 4, totalReviewCount: 20, averageRating: 4.9 },
        });
      }
      return queryResult(undefined);
    });

    renderPage();
    expect(screen.queryByText('seller-1')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Open seller Linen Studio' }));
    expect(await screen.findByText('4.9')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open shop' })).toHaveAttribute(
      'href',
      'https://www.etsy.com/shop/LinenStudio',
    );
  });

  it('never shows the internal seller id when no seller is joined', () => {
    renderPage();
    expect(screen.queryByText('seller-1')).not.toBeInTheDocument();
  });

  it('prefers the platform-declared review count over a zero local stat', async () => {
    const user = userEvent.setup();
    mockByChannel((channel) => {
      if (channel === 'listings.platforms') return queryResult(PLATFORM_OPTIONS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({
          items: [listing({ seller: { id: 'seller-1', name: 'Linen Studio' } })],
          total: 1,
        });
      }
      if (channel === 'sellers.get') {
        return queryResult({
          id: 'seller-1',
          platformId: 'etsy',
          externalId: 'shop-1',
          name: 'Linen Studio',
          reviewCount: 1200,
          metadata: {},
          stats: { listingCount: 0, totalReviewCount: 0 },
        });
      }
      return queryResult(undefined);
    });

    renderPage();
    await user.click(screen.getByRole('button', { name: 'Open seller Linen Studio' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Reviews');
    expect(sellerMetric(dialog, 'Reviews')).toBe('1200');
  });

  it('shows a dash when there is no review count at all', async () => {
    const user = userEvent.setup();
    mockByChannel((channel) => {
      if (channel === 'listings.platforms') return queryResult(PLATFORM_OPTIONS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({
          items: [listing({ seller: { id: 'seller-1', name: 'Linen Studio' } })],
          total: 1,
        });
      }
      if (channel === 'sellers.get') {
        return queryResult({
          id: 'seller-1',
          platformId: 'etsy',
          externalId: 'shop-1',
          name: 'Linen Studio',
          metadata: {},
          stats: { listingCount: 0, totalReviewCount: 0 },
        });
      }
      return queryResult(undefined);
    });

    renderPage();
    await user.click(screen.getByRole('button', { name: 'Open seller Linen Studio' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Reviews');
    expect(sellerMetric(dialog, 'Reviews')).toBe('—');
  });

  it('shows the honest empty state when nothing is persisted', () => {
    mockByChannel((channel) =>
      channel === 'listings.platforms'
        ? queryResult(PLATFORM_OPTIONS)
        : queryResult<ListingsListResult>({ items: [], total: 0 }),
    );

    renderPage();

    expect(screen.getByText('No captured listings yet')).toBeInTheDocument();
    expect(screen.getByText('0 listings')).toBeInTheDocument();
  });

  it('surfaces a load error with a retry action', () => {
    mockByChannel((channel) =>
      channel === 'listings.platforms'
        ? queryResult(PLATFORM_OPTIONS)
        : queryResult<ListingsListResult>(undefined as never, new Error('database unavailable')),
    );

    renderPage();

    expect(screen.getByText('Could not load captured listings')).toBeInTheDocument();
    expect(screen.getByText('database unavailable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('re-queries with the submitted title search', async () => {
    const user = userEvent.setup();
    renderPage();

    await user.type(screen.getByLabelText('Search titles'), 'linen');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => {
      expect(useIpcQueryMock).toHaveBeenCalledWith(
        ['listings', 'list', { limit: 100, query: 'linen' }],
        expect.any(Function),
      );
    });
  });
});
