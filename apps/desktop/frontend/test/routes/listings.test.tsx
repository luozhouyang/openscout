import type { ListingsListResult, PlatformListing } from '@openscout/contracts';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { ListingsPage } from '../../src/routes/listings';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

function mockByChannel(impl: (channel: string) => unknown): void {
  useIpcQueryMock.mockImplementation((queryKey: unknown[]) =>
    impl([queryKey[0], queryKey[1]].join('.')),
  );
}

const PLATFORMS = [
  { id: 'etsy', name: 'etsy', displayName: 'Etsy', enabled: true },
  { id: 'temu', name: 'temu', displayName: 'Temu', enabled: true },
];

function listing(overrides: Partial<PlatformListing> = {}): PlatformListing {
  return {
    id: 'listing-1',
    platform: 'etsy',
    externalId: '8123456001',
    url: 'https://www.etsy.com/listing/8123456001',
    title: 'Linen wall art print',
    price: 24.5,
    currency: 'USD',
    sellerId: 'seller-1',
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  };
}

function queryResult<T>(data: T, error: Error | null = null) {
  return { data, isLoading: false, error, refetch: vi.fn() };
}

function renderPage() {
  return render(
    <I18nProvider initialLocale="en">
      <ListingsPage />
    </I18nProvider>,
  );
}

function mockListings(overrides: Partial<PlatformListing> = {}): void {
  mockByChannel((channel) =>
    channel === 'platforms.list'
      ? queryResult(PLATFORMS)
      : queryResult<ListingsListResult>({ items: [listing(overrides)], total: 1 }),
  );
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
  mockByChannel((channel) => {
    switch (channel) {
      case 'platforms.list':
        return queryResult(PLATFORMS);
      case 'listings.list':
        return queryResult<ListingsListResult>({ items: [listing()], total: 1 });
      default:
        return queryResult(undefined);
    }
  });
});

describe('ListingsPage', () => {
  it('renders collected rows with the platform display name', () => {
    renderPage();

    expect(screen.getByRole('link', { name: 'Linen wall art print' })).toHaveAttribute(
      'href',
      'https://www.etsy.com/listing/8123456001',
    );
    expect(screen.getByText('Etsy')).toBeInTheDocument();
    expect(screen.getByText('USD 24.50')).toBeInTheDocument();
    expect(screen.getByText('1 listings')).toBeInTheDocument();
  });

  it('opens the seller drawer from the joined seller name', async () => {
    const user = userEvent.setup();
    mockListings({
      seller: {
        id: 'seller-1',
        name: 'Linen Studio',
        shopUrl: 'https://www.etsy.com/shop/LinenStudio',
      },
    });
    mockByChannel((channel) => {
      if (channel === 'platforms.list') return queryResult(PLATFORMS);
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
          platform: 'etsy',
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
      if (channel === 'platforms.list') return queryResult(PLATFORMS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({
          items: [listing({ seller: { id: 'seller-1', name: 'Linen Studio' } })],
          total: 1,
        });
      }
      if (channel === 'sellers.get') {
        return queryResult({
          id: 'seller-1',
          platform: 'etsy',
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
      if (channel === 'platforms.list') return queryResult(PLATFORMS);
      if (channel === 'listings.list') {
        return queryResult<ListingsListResult>({
          items: [listing({ seller: { id: 'seller-1', name: 'Linen Studio' } })],
          total: 1,
        });
      }
      if (channel === 'sellers.get') {
        return queryResult({
          id: 'seller-1',
          platform: 'etsy',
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
      channel === 'platforms.list'
        ? queryResult(PLATFORMS)
        : queryResult<ListingsListResult>({ items: [], total: 0 }),
    );

    renderPage();

    expect(screen.getByText('No captured listings yet')).toBeInTheDocument();
    expect(screen.getByText('0 listings')).toBeInTheDocument();
  });

  it('surfaces a load error with a retry action', () => {
    mockByChannel((channel) =>
      channel === 'platforms.list'
        ? queryResult(PLATFORMS)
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
