import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CreateListingDialog } from '../../../src/features/ops/products/create-listing-dialog';
import {
  ProductsPage,
  formatMinorAmount,
  parsePriceToMinor,
} from '../../../src/features/ops/products/page';
import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';

const { bindingInvokeMock } = vi.hoisted(() => ({ bindingInvokeMock: vi.fn() }));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const CONNECTION = {
  id: 'conn-1',
  platform: 'etsy',
  authMethod: 'oauth',
  shopExternalId: 'shop-42',
  shopName: 'Moonlight Studio',
  marketplace: 'US',
  currency: 'USD',
  status: 'connected',
  scopes: [],
  capabilities: {
    productsRead: true,
    productsWrite: true,
    productsCreate: true,
    ordersRead: true,
    ordersDetail: true,
    fulfillmentWrite: true,
    adsRead: false,
  },
  hasCredentials: true,
  lastVerifiedAt: '2026-12-18T10:00:00.000Z',
  lastError: null,
  createdAt: '2026-12-17T00:00:00.000Z',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

const READ_ONLY_CONNECTION = {
  ...CONNECTION,
  id: 'conn-2',
  shopExternalId: 'shop-read-only',
  shopName: 'Read Only Shop',
  capabilities: {
    ...CONNECTION.capabilities,
    productsWrite: false,
  },
};

const UNREADABLE_CONNECTION = {
  ...CONNECTION,
  id: 'conn-3',
  platform: 'amazon',
  shopExternalId: 'amz-shop',
  shopName: 'Amazon No Products',
  capabilities: {
    ...CONNECTION.capabilities,
    productsRead: false,
    productsWrite: false,
    productsCreate: false,
  },
};

const AMAZON_LIVE_CONNECTION = {
  ...CONNECTION,
  id: 'conn-4',
  platform: 'amazon',
  shopExternalId: 'amz-live',
  shopName: 'Amazon Live',
};

const CREATE_DISABLED_CONNECTION = {
  ...CONNECTION,
  id: 'conn-5',
  shopExternalId: 'etsy-no-create',
  shopName: 'Etsy No Create',
  capabilities: {
    ...CONNECTION.capabilities,
    productsCreate: false,
  },
};

const PLATFORM_CATALOG = [
  {
    platform: 'etsy',
    displayName: 'Etsy',
    available: true,
    unavailableReason: '',
    authMethods: [],
    capabilities: CONNECTION.capabilities,
  },
  {
    platform: 'amazon',
    displayName: 'Amazon',
    available: true,
    unavailableReason: '',
    authMethods: [],
    capabilities: CONNECTION.capabilities,
  },
];

const LISTING = {
  externalListingId: 'listing-101',
  title: 'Linen Tote Bag',
  status: 'active',
  priceMinor: 1999,
  currency: 'USD',
  url: 'https://example.test/listing-101',
  attributes: { material: 'linen' },
};

const SECOND_LISTING = {
  externalListingId: 'listing-102',
  title: 'Canvas Weekender',
  status: 'draft',
  priceMinor: 4599,
  currency: 'USD',
  url: 'https://example.test/listing-102',
  attributes: null,
};

const DETAIL_ITEMS = [
  {
    externalItemId: 'item-201',
    parentItemId: 'item-200',
    itemType: 'variation',
    title: 'Linen Tote Bag - Natural',
    sellerSku: 'TOTE-NAT',
    identifiers: [
      { type: 'listing_id', value: 'listing-101' },
      { type: 'product_id', value: 'prod-7' },
      { type: 'sku', value: 'SKU-NAT' },
      { type: 'variation', value: 'var-1' },
    ],
    priceMinor: 1999,
    currency: 'USD',
    status: 'active',
    attributes: { color: 'natural' },
  },
  {
    externalItemId: 'item-202',
    parentItemId: 'item-200',
    itemType: 'variation',
    title: 'Linen Tote Bag - Charcoal',
    sellerSku: 'TOTE-CHAR',
    identifiers: [],
    priceMinor: 2299,
    currency: 'USD',
    status: 'inactive',
    attributes: null,
  },
];

const DETAIL = {
  listing: LISTING,
  items: DETAIL_ITEMS,
};

interface InvokeHandlers {
  connections?: () => unknown;
  catalog?: () => unknown;
  listings?: (input: unknown) => unknown;
  detail?: (input: unknown) => unknown;
  update?: (input: unknown) => unknown;
  create?: (input: unknown) => unknown;
}

function setupInvoke(handlers: InvokeHandlers = {}): void {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    if (path === 'OpsStoresService.GetPlatformCatalog') {
      return handlers.catalog ? handlers.catalog() : Promise.resolve(PLATFORM_CATALOG);
    }
    if (path === 'OpsStoresService.ListConnections') {
      return handlers.connections
        ? handlers.connections()
        : Promise.resolve({ connections: [CONNECTION] });
    }
    if (path === 'OpsProductsService.ListListings') {
      return handlers.listings
        ? handlers.listings(args[0])
        : Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            items: [LISTING],
            nextCursor: '',
          });
    }
    if (path === 'OpsProductsService.GetListing') {
      return handlers.detail ? handlers.detail(args[0]) : Promise.resolve(DETAIL);
    }
    if (path === 'OpsProductsService.UpdateListing') {
      return handlers.update
        ? handlers.update(args[0])
        : Promise.resolve({
            synced: true,
            connectionId: 'conn-1',
            externalListingId: 'listing-101',
          });
    }
    if (path === 'OpsProductsService.CreateListing') {
      return handlers.create
        ? handlers.create(args[0])
        : Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            listing: { ...LISTING, externalListingId: 'listing-created', title: 'Created Listing' },
          });
    }
    return Promise.resolve(undefined);
  });
}

function callsTo(path: string): unknown[][] {
  return bindingInvokeMock.mock.calls
    .filter(([called]) => called === path)
    .map((call) => call.slice(1));
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <ProductsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
});

describe('ProductsPage connections and capabilities', () => {
  it('shows an empty state linking to stores and sends no product requests when no connection exists', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [] }),
    });
    renderPage();

    expect(await screen.findByText('No store connections')).toBeInTheDocument();
    expect(
      screen.getByText('Connect a store on the Stores page before viewing live listings.'),
    ).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Go to Stores' });
    expect(link).toHaveAttribute('href', '#/ops/stores');
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
      offset: 0,
    });
    expect(callsTo('OpsProductsService.ListListings')).toHaveLength(0);
    expect(callsTo('OpsProductsService.GetListing')).toHaveLength(0);
    expect(callsTo('OpsProductsService.UpdateListing')).toHaveLength(0);
  });

  it('renders Chinese copy for the empty connections state', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [] }),
    });
    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '商品' })).toBeInTheDocument();
    expect(await screen.findByText('没有店铺连接')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '前往店铺连接' })).toHaveAttribute(
      'href',
      '#/ops/stores',
    );
  });

  it('shows a platform-specific empty state when the selected platform has no connections', async () => {
    const user = userEvent.setup();
    setupInvoke();
    renderPage();

    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    await chooseOption(user, screen.getByLabelText('Platform'), 'Amazon');

    expect(
      await screen.findByText(
        'No connected stores for this platform yet. Switch platforms or connect a store on the Stores page.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to Stores' })).toHaveAttribute(
      'href',
      '#/ops/stores',
    );
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument();
    expect(
      callsTo('OpsProductsService.ListListings').some(
        ([input]) => (input as Record<string, unknown>).connectionId === '',
      ),
    ).toBe(false);
  });

  it('shows a redacted connections error and retries loading connections', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      connections: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer secret-token connection offline'));
        }
        return Promise.resolve({ connections: [CONNECTION] });
      },
    });
    renderPage();

    expect(await screen.findByText('Failed to load store connections')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] connection offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();
    expect(callsTo('OpsProductsService.ListListings')).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(attempt).toBeGreaterThanOrEqual(2);
  });

  it('explains productsRead unsupported and does not call product APIs', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [UNREADABLE_CONNECTION] }),
    });
    renderPage();

    expect(await screen.findByText('This platform cannot read products')).toBeInTheDocument();
    expect(
      screen.getByText(
        'This store connection does not declare the productsRead capability or is not authorized yet, so listings cannot be loaded.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
    expect(callsTo('OpsProductsService.ListListings')).toHaveLength(0);
    expect(callsTo('OpsProductsService.GetListing')).toHaveLength(0);
    expect(callsTo('OpsProductsService.UpdateListing')).toHaveLength(0);
  });

  it('hides editing UI and does not call UpdateListing when productsWrite is false', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [READ_ONLY_CONNECTION] }),
      listings: () =>
        Promise.resolve({
          connectionId: 'conn-2',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: '',
        }),
    });
    renderPage();

    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The productsWrite capability is unavailable for this connection, so this listing cannot be edited.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Linen Tote Bag' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));
    expect(await screen.findByText('Linen Tote Bag - Natural')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Edit details for Linen Tote Bag' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();
    expect(callsTo('OpsProductsService.UpdateListing')).toHaveLength(0);
  });
});

describe('ProductsPage listings', () => {
  it('calls ListListings with the connection and limit and shows loading state', async () => {
    let resolveListings!: (value: unknown) => void;
    const pending = new Promise((resolve) => {
      resolveListings = resolve;
    });
    setupInvoke({
      listings: () => pending,
    });
    renderPage();

    expect(await screen.findByRole('status', { name: 'Loading listings…' })).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
      connectionId: 'conn-1',
      limit: 20,
    });

    await act(async () => {
      resolveListings({
        connectionId: 'conn-1',
        platform: 'etsy',
        items: [LISTING],
        nextCursor: '',
      });
    });
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(screen.getByText('active')).toBeInTheDocument();
    expect(screen.getByText('USD 19.99')).toBeInTheDocument();
    expect(screen.getByText('listing-101')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'https://example.test/listing-101' })).toHaveAttribute(
      'href',
      'https://example.test/listing-101',
    );
  });

  it('submits query and status filters and resets them', async () => {
    const user = userEvent.setup();
    setupInvoke();
    renderPage();

    await screen.findByText('Linen Tote Bag');
    expect(callsTo('OpsProductsService.ListListings')[0]?.[0]).toEqual({
      connectionId: 'conn-1',
      limit: 20,
    });

    await user.type(screen.getByLabelText('Keyword'), ' tote ');
    await user.type(screen.getByLabelText('Status'), ' active ');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
        connectionId: 'conn-1',
        query: 'tote',
        status: 'active',
        limit: 20,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => {
      const calls = callsTo('OpsProductsService.ListListings');
      expect(calls[calls.length - 1]?.[0]).toEqual({
        connectionId: 'conn-1',
        limit: 20,
      });
    });
    expect(screen.getByLabelText('Keyword')).toHaveValue('');
    expect(screen.getByLabelText('Status')).toHaveValue('');
  });

  it('shows a redacted listings error and recovers through retry', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      listings: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer secret-token offline'));
        }
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: '',
        });
      },
    });
    renderPage();

    expect(await screen.findByText('Failed to load listings')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(attempt).toBeGreaterThanOrEqual(2);
  });

  it('shows an empty listings state when the connection has no listings', async () => {
    setupInvoke({
      listings: () =>
        Promise.resolve({ connectionId: 'conn-1', platform: 'etsy', items: [], nextCursor: '' }),
    });
    renderPage();

    expect(await screen.findByText('No listings')).toBeInTheDocument();
    expect(
      screen.getByText('No platform listings match the current connection and filters.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('renders pagination while loading, for empty results, and when loading fails', async () => {
    const user = userEvent.setup();
    let resolveFirst!: (value: unknown) => void;
    const pendingFirst = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    let failPageTwo = true;
    setupInvoke({
      listings: (input) => {
        const request = input as { cursor?: string };
        if (request.cursor === 'cursor-p2') {
          if (failPageTwo) {
            return Promise.reject(new Error('page two offline'));
          }
          return Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            items: [],
            nextCursor: '',
          });
        }
        return pendingFirst;
      },
    });
    const view = renderPage();
    expect(await screen.findByRole('status', { name: 'Loading listings…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeInTheDocument();

    await act(async () => {
      resolveFirst({
        connectionId: 'conn-1',
        platform: 'etsy',
        items: [LISTING],
        nextCursor: 'cursor-p2',
      });
    });
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Failed to load listings')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();

    failPageTwo = false;
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('No listings')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeEnabled();
    view.unmount();
  });

  it('clears detail, edit, and create dialog state when paging or changing page size', async () => {
    const user = userEvent.setup();
    setupInvoke({
      listings: (input) => {
        const cursor = (input as { cursor?: string }).cursor;
        if (cursor === 'cursor-p2') {
          return Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            items: [SECOND_LISTING],
            nextCursor: '',
          });
        }
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: 'cursor-p2',
        });
      },
    });
    renderPage();

    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));
    expect(await screen.findByText('Listing details')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Edit details for Linen Tote Bag' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Linen Tote Bag');

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Canvas Weekender')).toBeInTheDocument();
    expect(screen.queryByText('Listing details')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Title')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View details for Canvas Weekender' }));
    expect(await screen.findByText('Listing details')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(screen.queryByText('Listing details')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));
    expect(await screen.findByText('Listing details')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Create product' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next', hidden: true }));
    expect(await screen.findByText('Canvas Weekender')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.queryByText('Listing details')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));
    expect(await screen.findByText('Listing details')).toBeInTheDocument();
    await chooseOption(user, screen.getByRole('combobox', { name: 'Rows per page' }), '50');
    await waitFor(() => {
      const calls = callsTo('OpsProductsService.ListListings');
      expect(calls[calls.length - 1]?.[0]).toEqual({ connectionId: 'conn-1', limit: 50 });
    });
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(screen.queryByText('Listing details')).not.toBeInTheDocument();
  });

  it('walks cursor pages forward and backward and resets to page 1 on page size change', async () => {
    const user = userEvent.setup();
    setupInvoke({
      listings: (input) => {
        const cursor = (input as { cursor?: string }).cursor;
        if (cursor === 'cursor-p2') {
          return Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            items: [SECOND_LISTING],
            nextCursor: '',
          });
        }
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: 'cursor-p2',
        });
      },
    });
    renderPage();

    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
        connectionId: 'conn-1',
        cursor: 'cursor-p2',
        limit: 20,
      }),
    );
    expect(await screen.findByText('Canvas Weekender')).toBeInTheDocument();
    expect(screen.queryByText('Linen Tote Bag')).not.toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => {
      const calls = callsTo('OpsProductsService.ListListings');
      expect(calls[calls.length - 1]?.[0]).toEqual({
        connectionId: 'conn-1',
        limit: 20,
      });
    });
    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await screen.findByText('Canvas Weekender');
    await chooseOption(user, screen.getByRole('combobox', { name: 'Rows per page' }), '50');
    await waitFor(() => {
      const calls = callsTo('OpsProductsService.ListListings');
      expect(calls[calls.length - 1]?.[0]).toEqual({
        connectionId: 'conn-1',
        limit: 50,
      });
    });
    expect(await screen.findByText('Page 1')).toBeInTheDocument();
    expect(screen.queryByText('Page 2')).not.toBeInTheDocument();
  });

  it('resets filters and pager on filter submission and refresh while clearing detail', async () => {
    const user = userEvent.setup();
    setupInvoke({
      listings: (input) => {
        const request = input as { cursor?: string; query?: string };
        if (request.cursor === 'cursor-p2') {
          return Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            items: [SECOND_LISTING],
            nextCursor: '',
          });
        }
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: 'cursor-p2',
        });
      },
    });
    renderPage();

    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Canvas Weekender')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'View details for Canvas Weekender' }));
    expect(await screen.findByText('Listing details')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Keyword'), 'bag');
    await user.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
        connectionId: 'conn-1',
        query: 'bag',
        limit: 20,
      }),
    );
    expect(screen.queryByText('Listing details')).not.toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Canvas Weekender')).toBeInTheDocument();
    const callsBeforeRefresh = callsTo('OpsProductsService.ListListings').length;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(callsTo('OpsProductsService.ListListings').length).toBeGreaterThan(callsBeforeRefresh),
    );
    await waitFor(() => {
      const calls = callsTo('OpsProductsService.ListListings');
      expect(calls[calls.length - 1]?.[0]).toEqual({
        connectionId: 'conn-1',
        query: 'bag',
        limit: 20,
      });
    });
    expect(await screen.findByText('Page 1')).toBeInTheDocument();
  });
});

describe('ProductsPage listing detail', () => {
  it('loads GetListing and renders listing metadata, items, identifiers and missing identifiers', async () => {
    const user = userEvent.setup();
    setupInvoke();
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.GetListing', {
        connectionId: 'conn-1',
        externalListingId: 'listing-101',
      }),
    );
    expect(await screen.findByText('Listing details')).toBeInTheDocument();
    expect(await screen.findByText('Linen Tote Bag - Natural')).toBeInTheDocument();
    expect(
      screen.getAllByRole('link', { name: 'https://example.test/listing-101' }).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getByText('Listing attributes')).toBeInTheDocument();

    const firstItem = screen
      .getByRole('heading', { name: 'Linen Tote Bag - Natural' })
      .closest('article');
    expect(firstItem).not.toBeNull();
    const first = within(firstItem as HTMLElement);
    expect(first.getByText('item-201')).toBeInTheDocument();
    expect(first.getByText('item-200')).toBeInTheDocument();
    expect(first.getByText('variation')).toBeInTheDocument();
    expect(first.getByText('TOTE-NAT')).toBeInTheDocument();
    expect(first.getByText('USD 19.99')).toBeInTheDocument();
    expect(first.getAllByText('active').length).toBeGreaterThanOrEqual(2);
    expect(first.getByText('listing_id: listing-101')).toBeInTheDocument();
    expect(first.getByText('product_id: prod-7')).toBeInTheDocument();
    expect(first.getByText('sku: SKU-NAT')).toBeInTheDocument();
    expect(first.getByText('variation: var-1')).toBeInTheDocument();
    expect(first.getByText('Attributes')).toBeInTheDocument();

    const secondItem = screen
      .getByRole('heading', { name: 'Linen Tote Bag - Charcoal' })
      .closest('article');
    expect(secondItem).not.toBeNull();
    const second = within(secondItem as HTMLElement);
    expect(second.getByText('item-202')).toBeInTheDocument();
    expect(second.getByText('TOTE-CHAR')).toBeInTheDocument();
    expect(second.getByText('USD 22.99')).toBeInTheDocument();
    expect(second.getAllByText('inactive').length).toBeGreaterThanOrEqual(2);
    expect(second.getByText('None')).toBeInTheDocument();
  });

  it('shows a separate redacted detail error and retries GetListing', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      detail: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer detail-secret offline'));
        }
        return Promise.resolve(DETAIL);
      },
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));

    expect(await screen.findByText('Failed to load listing details')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] offline')).toBeInTheDocument();
    expect(screen.queryByText(/detail-secret/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry details' }));
    expect(await screen.findByText('Linen Tote Bag - Natural')).toBeInTheDocument();
    expect(attempt).toBeGreaterThanOrEqual(2);
  });

  it('renders the Chinese identifiers fallback for items without identifiers', async () => {
    const user = userEvent.setup();
    setupInvoke();
    renderPage('zh-CN');

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: '查看 Linen Tote Bag 的详情' }));

    expect(await screen.findByText('Listing 详情')).toBeInTheDocument();
    expect(
      await screen.findByRole('heading', { name: 'Linen Tote Bag - Charcoal' }),
    ).toBeInTheDocument();
    const secondItem = screen
      .getByRole('heading', { name: 'Linen Tote Bag - Charcoal' })
      .closest('article');
    expect(within(secondItem as HTMLElement).getByText('无')).toBeInTheDocument();
  });
});

describe('ProductsPage connection switching', () => {
  it('switches connections and platforms, reloads listings and clears old detail state', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () =>
        Promise.resolve({
          connections: [CONNECTION, READ_ONLY_CONNECTION, AMAZON_LIVE_CONNECTION],
        }),
      listings: (input) => {
        const connectionId = (input as { connectionId: string }).connectionId;
        if (connectionId === 'conn-2') {
          return Promise.resolve({
            connectionId: 'conn-2',
            platform: 'etsy',
            items: [{ ...LISTING, externalListingId: 'listing-201', title: 'Read Only Listing' }],
            nextCursor: '',
          });
        }
        if (connectionId === 'conn-4') {
          return Promise.resolve({
            connectionId: 'conn-4',
            platform: 'amazon',
            items: [{ ...LISTING, externalListingId: 'listing-401', title: 'Amazon Listing' }],
            nextCursor: '',
          });
        }
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: '',
        });
      },
    });
    renderPage();

    expect(await screen.findByText('Linen Tote Bag')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
      connectionId: 'conn-1',
      limit: 20,
    });

    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));
    expect(await screen.findByText('Listing details')).toBeInTheDocument();
    expect(await screen.findByText('Linen Tote Bag - Natural')).toBeInTheDocument();

    await chooseOption(user, screen.getByLabelText('Connection'), 'Read Only Shop');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
        connectionId: 'conn-2',
        limit: 20,
      }),
    );
    expect(await screen.findByText('Read Only Listing')).toBeInTheDocument();
    expect(screen.queryByText('Listing details')).not.toBeInTheDocument();
    expect(callsTo('OpsProductsService.GetListing')).toHaveLength(1);
    expect(screen.queryByText('Linen Tote Bag - Natural')).not.toBeInTheDocument();

    expect(screen.getByLabelText('Platform')).toHaveTextContent('All platforms');
    await chooseOption(user, screen.getByLabelText('Platform'), 'Amazon');
    expect(screen.getByLabelText('Platform')).toHaveTextContent('Amazon');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.ListListings', {
        connectionId: 'conn-4',
        limit: 20,
      }),
    );
    expect(await screen.findByText('Amazon Listing')).toBeInTheDocument();
    expect(callsTo('OpsProductsService.GetListing')).toHaveLength(1);
  });
});

describe('ProductsPage editing', () => {
  it('calls UpdateListing with exact minor units, closes the form and refreshes list and detail', async () => {
    const user = userEvent.setup();
    let listCalls = 0;
    let detailCalls = 0;
    let currentListing: Record<string, unknown> = { ...LISTING };
    let currentDetail: { listing: Record<string, unknown>; items: Record<string, unknown>[] } = {
      listing: { ...LISTING },
      items: DETAIL_ITEMS,
    };
    setupInvoke({
      listings: () => {
        listCalls += 1;
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [currentListing],
          nextCursor: '',
        });
      },
      detail: () => {
        detailCalls += 1;
        return Promise.resolve(currentDetail);
      },
      update: () => {
        currentListing = { ...currentListing, title: 'Updated Tote', priceMinor: 2010 };
        currentDetail = { listing: currentListing, items: currentDetail.items };
        return Promise.resolve({
          synced: true,
          connectionId: 'conn-1',
          externalListingId: 'listing-101',
        });
      },
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'View details for Linen Tote Bag' }));
    await screen.findByText('Linen Tote Bag - Natural');
    expect(detailCalls).toBe(1);

    await user.click(screen.getByRole('button', { name: 'Edit Linen Tote Bag' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Linen Tote Bag');
    expect(screen.getByLabelText('Price')).toHaveValue('19.99');

    await user.clear(screen.getByLabelText('Title'));
    await user.type(screen.getByLabelText('Title'), 'Updated Tote');
    await user.clear(screen.getByLabelText('Price'));
    await user.type(screen.getByLabelText('Price'), '20.10');
    await user.click(screen.getByRole('button', { name: 'Save listing' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.UpdateListing', {
        connectionId: 'conn-1',
        externalListingId: 'listing-101',
        title: 'Updated Tote',
        priceMinor: 2010,
      }),
    );
    expect(await screen.findByText('Listing updated.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText('Title')).not.toBeInTheDocument());
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(detailCalls).toBeGreaterThanOrEqual(2));
    expect(screen.getAllByText('USD 20.10').length).toBeGreaterThan(0);
  });

  it('keeps the form and shows a redacted error when UpdateListing fails', async () => {
    const user = userEvent.setup();
    setupInvoke({
      update: () => Promise.reject(new Error('Bearer super-secret-token rejected')),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Edit Linen Tote Bag' }));
    await user.clear(screen.getByLabelText('Title'));
    await user.type(screen.getByLabelText('Title'), 'Failed Tote');
    await user.clear(screen.getByLabelText('Price'));
    await user.type(screen.getByLabelText('Price'), '25.00');
    await user.click(screen.getByRole('button', { name: 'Save listing' }));

    expect(await screen.findByText('Failed to save listing')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.UpdateListing', {
      connectionId: 'conn-1',
      externalListingId: 'listing-101',
      title: 'Failed Tote',
      priceMinor: 2500,
    });
    expect(screen.getByLabelText('Title')).toHaveValue('Failed Tote');
    expect(screen.getByLabelText('Price')).toHaveValue('25.00');
  });

  it('validates required title and decimal price before calling UpdateListing', async () => {
    const user = userEvent.setup();
    setupInvoke();
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Edit Linen Tote Bag' }));
    await user.clear(screen.getByLabelText('Title'));
    await user.click(screen.getByRole('button', { name: 'Save listing' }));
    expect(await screen.findByText('Title is required.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Title'), 'Valid Tote');
    await user.clear(screen.getByLabelText('Price'));
    await user.type(screen.getByLabelText('Price'), '12.345');
    await user.click(screen.getByRole('button', { name: 'Save listing' }));
    expect(
      await screen.findByText('Enter a valid non-negative price with up to two decimal places.'),
    ).toBeInTheDocument();
    expect(callsTo('OpsProductsService.UpdateListing')).toHaveLength(0);
  });
});

describe('ProductsPage listing creation', () => {
  it('disables the Create product button when the connection lacks productsCreate', async () => {
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CREATE_DISABLED_CONNECTION] }),
      listings: () =>
        Promise.resolve({
          connectionId: 'conn-5',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: '',
        }),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    expect(screen.getByRole('button', { name: 'Create product' })).toBeDisabled();
  });

  it('creates an Etsy listing with exact input, refreshes the list and resets the form on reopen', async () => {
    const user = userEvent.setup();
    let created = false;
    let listCalls = 0;
    setupInvoke({
      listings: () => {
        listCalls += 1;
        if (created) {
          return Promise.resolve({
            connectionId: 'conn-1',
            platform: 'etsy',
            items: [{ ...LISTING, externalListingId: 'listing-new', title: 'New Tote' }],
            nextCursor: '',
          });
        }
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          items: [LISTING],
          nextCursor: '',
        });
      },
      create: () => {
        created = true;
        return Promise.resolve({
          connectionId: 'conn-1',
          platform: 'etsy',
          listing: { ...LISTING, externalListingId: 'listing-new', title: 'New Tote' },
        });
      },
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    const createButton = screen.getByRole('button', { name: 'Create product' });
    expect(createButton).toBeEnabled();
    await user.click(createButton);

    const dialog = await screen.findByRole('dialog');
    const d = within(dialog);
    expect(d.getByLabelText('Currency')).toHaveValue('USD');
    expect(d.queryByLabelText('SKU')).not.toBeInTheDocument();

    await user.type(d.getByLabelText('Title'), 'New Tote');
    await user.type(d.getByLabelText('Description'), 'Handmade tote bag');
    await user.type(d.getByLabelText('Price'), '19.99');
    await user.clear(d.getByLabelText('Quantity'));
    await user.type(d.getByLabelText('Quantity'), '3');
    await user.clear(d.getByLabelText('Currency'));
    await user.type(d.getByLabelText('Currency'), 'EUR');
    await user.type(d.getByLabelText('Taxonomy ID'), '1234');
    await chooseOption(user, d.getByLabelText('Who Made'), 'Someone else');
    await chooseOption(user, d.getByLabelText('When Made'), 'Before 2020');
    await user.type(d.getByLabelText('Shipping Profile ID'), '5678');
    await user.type(d.getByLabelText('Tags'), 'tote, linen , handmade');
    await user.type(d.getByLabelText('Materials'), 'linen, cotton');
    await user.click(d.getByRole('button', { name: 'Create listing' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.CreateListing', {
        connectionId: 'conn-1',
        title: 'New Tote',
        description: 'Handmade tote bag',
        priceMinor: 1999,
        quantity: 3,
        currency: 'EUR',
        taxonomyId: 1234,
        whoMade: 'someone_else',
        whenMade: 'before_2020',
        shippingProfileId: 5678,
        tags: ['tote', 'linen', 'handmade'],
        materials: ['linen', 'cotton'],
      }),
    );
    expect(await screen.findByText('Listing created: New Tote (listing-new)')).toBeInTheDocument();
    expect(await screen.findByText('New Tote')).toBeInTheDocument();
    await waitFor(() => expect(listCalls).toBeGreaterThanOrEqual(2));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create product' }));
    const reopened = within(await screen.findByRole('dialog'));
    expect(reopened.getByLabelText('Title')).toHaveValue('');
    expect(reopened.getByLabelText('Description')).toHaveValue('');
    expect(reopened.getByLabelText('Price')).toHaveValue('');
    expect(reopened.getByLabelText('Quantity')).toHaveValue('1');
    expect(reopened.getByLabelText('Currency')).toHaveValue('USD');
  });

  it('keeps the Etsy form and shows a redacted error when creation fails', async () => {
    const user = userEvent.setup();
    setupInvoke({
      create: () => Promise.reject(new Error('Bearer create-secret rejected')),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Create product' }));
    const d = within(await screen.findByRole('dialog'));
    await user.type(d.getByLabelText('Title'), 'Broken Tote');
    await user.type(d.getByLabelText('Description'), 'Still here');
    await user.type(d.getByLabelText('Price'), '12.50');
    await user.type(d.getByLabelText('Taxonomy ID'), '999');
    await user.click(d.getByRole('button', { name: 'Create listing' }));

    expect(await d.findByText('Failed to create listing')).toBeInTheDocument();
    expect(d.getByText('Bearer [REDACTED] rejected')).toBeInTheDocument();
    expect(d.queryByText(/create-secret/)).not.toBeInTheDocument();
    expect(d.getByLabelText('Title')).toHaveValue('Broken Tote');
    expect(d.getByLabelText('Description')).toHaveValue('Still here');
    expect(d.getByLabelText('Price')).toHaveValue('12.50');
    expect(callsTo('OpsProductsService.CreateListing')).toHaveLength(1);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('keeps form input when the connection currency prop changes while open', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const onCreated = vi.fn();
    type DialogConnection = Parameters<typeof CreateListingDialog>[0]['connection'];
    const connection = { ...CONNECTION, currency: 'USD' } as unknown as DialogConnection;
    const renderDialog = (nextConnection: DialogConnection) => (
      <I18nProvider initialLocale="en">
        <CreateListingDialog
          open
          connection={nextConnection}
          platform="etsy"
          onClose={onClose}
          onCreated={onCreated}
        />
      </I18nProvider>
    );
    const { rerender } = render(renderDialog(connection));

    await user.type(screen.getByLabelText('Title'), 'Handmade Mug');
    await user.type(screen.getByLabelText('Price'), '12.50');

    rerender(renderDialog({ ...connection, currency: 'EUR' }));

    expect(screen.getByLabelText('Title')).toHaveValue('Handmade Mug');
    expect(screen.getByLabelText('Price')).toHaveValue('12.50');
    expect(screen.getByLabelText('Currency')).toHaveValue('USD');
  });

  it('validates Etsy required fields, positive price and positive integer quantity', async () => {
    const user = userEvent.setup();
    setupInvoke();
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Create product' }));
    const d = within(await screen.findByRole('dialog'));
    await user.click(d.getByRole('button', { name: 'Create listing' }));
    expect(await d.findByText('Title is required.')).toBeInTheDocument();
    expect(d.getByText('Description is required for Etsy listings.')).toBeInTheDocument();
    expect(
      d.getByText('Enter a valid price greater than 0 with at most two decimal places.'),
    ).toBeInTheDocument();
    expect(d.getByText('Taxonomy ID must be a required positive integer.')).toBeInTheDocument();
    expect(callsTo('OpsProductsService.CreateListing')).toHaveLength(0);

    await user.type(d.getByLabelText('Title'), 'Invalid Tote');
    await user.type(d.getByLabelText('Description'), 'Description');
    await user.type(d.getByLabelText('Price'), '0');
    await user.clear(d.getByLabelText('Quantity'));
    await user.type(d.getByLabelText('Quantity'), '1.5');
    await user.type(d.getByLabelText('Taxonomy ID'), 'abc');
    await user.click(d.getByRole('button', { name: 'Create listing' }));
    expect(
      await d.findByText('Enter a valid price greater than 0 with at most two decimal places.'),
    ).toBeInTheDocument();
    expect(d.getByText('Quantity must be a positive integer.')).toBeInTheDocument();
    expect(d.getByText('Taxonomy ID must be a required positive integer.')).toBeInTheDocument();
    expect(callsTo('OpsProductsService.CreateListing')).toHaveLength(0);
  });

  it('creates an Amazon listing with SKU, product type and parsed attributes JSON', async () => {
    const user = userEvent.setup();
    let created = false;
    setupInvoke({
      connections: () => Promise.resolve({ connections: [AMAZON_LIVE_CONNECTION] }),
      listings: () =>
        Promise.resolve({
          connectionId: 'conn-4',
          platform: 'amazon',
          items: [LISTING],
          nextCursor: '',
        }),
      create: () => {
        created = true;
        return Promise.resolve({
          connectionId: 'conn-4',
          platform: 'amazon',
          listing: { ...LISTING, externalListingId: 'amz-listing-1', title: 'Amazon Bag' },
        });
      },
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Create product' }));
    const dialog = await screen.findByRole('dialog');
    const d = within(dialog);
    expect(d.getByLabelText('SKU')).toBeInTheDocument();
    expect(d.getByLabelText('Product Type')).toBeInTheDocument();
    expect(d.getByLabelText('Attributes JSON')).toBeInTheDocument();
    expect(d.queryByLabelText('Taxonomy ID')).not.toBeInTheDocument();
    expect(d.queryByLabelText('Who Made')).not.toBeInTheDocument();

    await user.type(d.getByLabelText('Title'), 'Amazon Bag');
    await user.type(d.getByLabelText('Description'), 'Durable bag');
    await user.type(d.getByLabelText('Price'), '49.50');
    await user.type(d.getByLabelText('SKU'), 'AMZ-001');
    await user.type(d.getByLabelText('Product Type'), 'LUGGAGE');
    fireEvent.change(d.getByLabelText('Attributes JSON'), {
      target: { value: '{"brand":"Acme"}' },
    });
    await user.click(d.getByRole('button', { name: 'Create listing' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsProductsService.CreateListing', {
        connectionId: 'conn-4',
        title: 'Amazon Bag',
        description: 'Durable bag',
        priceMinor: 4950,
        quantity: 1,
        currency: 'USD',
        sku: 'AMZ-001',
        productType: 'LUGGAGE',
        attributes: { brand: 'Acme' },
      }),
    );
    expect(
      await screen.findByText('Listing created: Amazon Bag (amz-listing-1)'),
    ).toBeInTheDocument();
    expect(created).toBe(true);
  });

  it('shows a form error and does not submit when Amazon attributes JSON is not an object', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [AMAZON_LIVE_CONNECTION] }),
      listings: () =>
        Promise.resolve({
          connectionId: 'conn-4',
          platform: 'amazon',
          items: [LISTING],
          nextCursor: '',
        }),
    });
    renderPage();

    await screen.findByText('Linen Tote Bag');
    await user.click(screen.getByRole('button', { name: 'Create product' }));
    const d = within(await screen.findByRole('dialog'));
    await user.type(d.getByLabelText('Title'), 'Bad JSON Bag');
    await user.type(d.getByLabelText('Price'), '10.00');
    await user.type(d.getByLabelText('SKU'), 'SKU-BAD');
    await user.type(d.getByLabelText('Product Type'), 'LUGGAGE');
    fireEvent.change(d.getByLabelText('Attributes JSON'), { target: { value: '{not-json' } });
    await user.click(d.getByRole('button', { name: 'Create listing' }));

    expect(await d.findByText('Attributes JSON must be a valid JSON object.')).toBeInTheDocument();
    expect(callsTo('OpsProductsService.CreateListing')).toHaveLength(0);

    fireEvent.change(d.getByLabelText('Attributes JSON'), { target: { value: '[]' } });
    await user.click(d.getByRole('button', { name: 'Create listing' }));
    expect(d.getByText('Attributes JSON must be a valid JSON object.')).toBeInTheDocument();
    expect(callsTo('OpsProductsService.CreateListing')).toHaveLength(0);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('price helpers', () => {
  it('parses decimal strings into integer minor units without floating point errors', () => {
    expect(parsePriceToMinor('19.99')).toBe(1999);
    expect(parsePriceToMinor('0.29')).toBe(29);
    expect(parsePriceToMinor('20.10')).toBe(2010);
    expect(parsePriceToMinor('12')).toBe(1200);
    expect(parsePriceToMinor('12.')).toBe(1200);
    expect(parsePriceToMinor('12.345')).toBeNull();
    expect(parsePriceToMinor('-1')).toBeNull();
    expect(parsePriceToMinor('abc')).toBeNull();
    expect(parsePriceToMinor('')).toBeNull();
  });

  it('formats minor units for display with two decimal places', () => {
    expect(formatMinorAmount(1999, 'USD')).toBe('USD 19.99');
    expect(formatMinorAmount(2010, 'USD')).toBe('USD 20.10');
    expect(formatMinorAmount(5, 'EUR')).toBe('EUR 0.05');
  });
});
