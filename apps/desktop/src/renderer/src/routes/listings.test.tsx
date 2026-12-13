import type { ListingsListResult, PlatformListing } from '@product-scout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../i18n';
import { ListingsPage } from './listings';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));

vi.mock('../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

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
  useIpcQueryMock.mockImplementation((channel: string) =>
    channel === 'platforms.list'
      ? queryResult(PLATFORMS)
      : queryResult<ListingsListResult>({ items: [listing(overrides)], total: 1 }),
  );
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

  it('links the joined seller name to the shop', () => {
    mockListings({
      seller: {
        id: 'seller-1',
        name: 'Linen Studio',
        shopUrl: 'https://www.etsy.com/shop/LinenStudio',
      },
    });

    renderPage();

    expect(screen.getByRole('link', { name: 'Linen Studio' })).toHaveAttribute(
      'href',
      'https://www.etsy.com/shop/LinenStudio',
    );
    // The internal seller row id is never the primary label.
    expect(screen.queryByText('seller-1')).not.toBeInTheDocument();
  });

  it('renders the joined seller name as plain text when there is no shop url', () => {
    mockListings({ seller: { id: 'seller-1', name: 'Linen Studio' } });

    renderPage();

    const name = screen.getByText('Linen Studio');
    expect(name.closest('a')).toBeNull();
    expect(screen.queryByText('seller-1')).not.toBeInTheDocument();
  });

  it('falls back to the stored seller id when no seller summary is joined', () => {
    mockListings();

    renderPage();

    expect(screen.getByText('seller-1').closest('a')).toBeNull();
  });

  it('shows the honest empty state when nothing is persisted', () => {
    useIpcQueryMock.mockImplementation((channel: string) =>
      channel === 'platforms.list'
        ? queryResult(PLATFORMS)
        : queryResult<ListingsListResult>({ items: [], total: 0 }),
    );

    renderPage();

    expect(screen.getByText('No captured listings yet')).toBeInTheDocument();
    expect(screen.getByText('0 listings')).toBeInTheDocument();
  });

  it('surfaces a load error with a retry action', () => {
    useIpcQueryMock.mockImplementation((channel: string) =>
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
      expect(useIpcQueryMock).toHaveBeenCalledWith('listings.list', {
        limit: 100,
        query: 'linen',
      });
    });
  });
});
