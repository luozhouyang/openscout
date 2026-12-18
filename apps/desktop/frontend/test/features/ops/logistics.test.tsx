import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { BindingError } from '../../../src/lib/errors';
import {
  LogisticsPage,
  isQuoteExpired,
  readLogisticsContextFromHash,
  sortQuotes,
} from '../../../src/features/ops/logistics/page';

const { bindingInvokeMock } = vi.hoisted(() => ({
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const FUTURE = '2999-01-01T00:00:00.000Z';
const PAST = '2020-01-01T00:00:00.000Z';

function makeConnection(overrides: Record<string, unknown> = {}) {
  return {
    id: 'conn-1',
    platform: 'etsy',
    authMethod: 'token',
    shopExternalId: 'shop-1',
    shopName: 'Shop One',
    marketplace: 'etsy',
    currency: 'USD',
    status: 'connected',
    scopes: ['orders_r'],
    capabilities: {
      productsRead: true,
      productsWrite: true,
      ordersRead: true,
      ordersDetail: true,
      fulfillmentWrite: true,
      adsRead: false,
    },
    hasCredentials: true,
    lastVerifiedAt: null,
    lastError: null,
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function makeQuote(overrides: Record<string, unknown> = {}) {
  return {
    id: 'quote-1',
    requestId: 'req-1',
    provider: 'provider-a',
    serviceCode: 'ground',
    carrierName: 'USPS',
    currency: 'USD',
    totalMinor: 1200,
    breakdownJson: JSON.stringify({ base: 1000, fuel: 200 }),
    etaMinDays: 2,
    etaMaxDays: 5,
    validUntil: FUTURE,
    rawJson: '{}',
    status: 'available',
    warning: '',
    ...overrides,
  };
}

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'req-1',
    requestedAt: '2026-12-18T10:00:00.000Z',
    weightGrams: 500,
    originJson: '',
    destinationJson: '',
    dimensionsJson: '',
    requirementsJson: '',
    ...overrides,
  };
}

function makeOrderSummary(externalOrderId: string, buyerName: string, itemTitle: string) {
  return {
    id: 'order-' + externalOrderId,
    externalOrderId,
    status: 'paid',
    currency: 'USD',
    subtotalMinor: 1000,
    shippingMinor: 0,
    taxMinor: 0,
    totalMinor: 1000,
    buyerName,
    shippingAddress: {
      name: 'Recipient One',
      line1: '123 Secret Street',
      line2: 'Apt 4',
      city: 'London',
      state: 'Greater London',
      postalCode: 'SW1A 1AA',
      country: 'GB',
    },
    placedAt: '2026-12-01T10:00:00.000Z',
    items: [
      {
        externalLineId: 'line-1',
        externalListingId: 'listing-1',
        externalItemId: 'item-1',
        title: itemTitle,
        sellerSku: 'SKU-1',
        identifiers: [],
        quantity: 2,
        unitPriceMinor: 500,
        currency: 'USD',
        attributes: {},
      },
    ],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setHash(hash: string) {
  window.history.replaceState(null, '', hash);
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <LogisticsPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

function mockHandlers(handlers: Record<string, (...args: unknown[]) => unknown> = {}) {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    const handler = handlers[path];
    if (handler !== undefined) {
      return Promise.resolve().then(() => handler(...args));
    }
    if (path === 'OpsStoresService.ListConnections') {
      return Promise.resolve({ connections: [makeConnection()] });
    }
    if (path === 'OpsOrdersService.GetOrder') {
      const input = (args[0] ?? {}) as { externalOrderId?: string };
      return Promise.resolve(
        makeOrderSummary(input.externalOrderId ?? 'EXT-1', 'Ada Lovelace', 'Ceramic mug'),
      );
    }
    return Promise.resolve(undefined);
  });
}

async function requestQuote(
  user: ReturnType<typeof userEvent.setup>,
  weight = '500',
  options: { originJson?: string } = {},
) {
  const weightInput = screen.getByLabelText('Weight (grams)');
  await user.clear(weightInput);
  await user.type(weightInput, weight);
  if (options.originJson !== undefined) {
    fireEvent.change(screen.getByLabelText('Origin JSON (optional)'), {
      target: { value: options.originJson },
    });
  }
  await user.click(screen.getByRole('button', { name: 'Get quotes' }));
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
  mockHandlers();
  setHash('#/ops/logistics');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readLogisticsContextFromHash', () => {
  it('parses connectionId and externalOrderId from the hash query string', () => {
    expect(
      readLogisticsContextFromHash(
        '#/ops/logistics?connectionId=conn%202&externalOrderId=EXT-9&foo=bar',
      ),
    ).toEqual({ connectionId: 'conn 2', externalOrderId: 'EXT-9' });
    expect(readLogisticsContextFromHash('#/ops/logistics')).toEqual({
      connectionId: '',
      externalOrderId: '',
    });
    expect(readLogisticsContextFromHash('#/ops/logistics?connectionId=')).toEqual({
      connectionId: '',
      externalOrderId: '',
    });
  });
});

describe('isQuoteExpired and sortQuotes', () => {
  const now = Date.parse('2026-12-18T00:00:00.000Z');

  it('treats blank, invalid, expired-status, and past quotes as expired', () => {
    expect(isQuoteExpired(makeQuote({ validUntil: '' }), now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: '   ' }), now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: 'not-a-date' }), now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ status: 'expired' }), now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: PAST }), now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: '2026-12-18T00:00:00.000Z' }), now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: FUTURE }), now)).toBe(false);
  });

  it('sorts successful quotes ascending by totalMinor and failed quotes last', () => {
    const sorted = sortQuotes([
      makeQuote({ id: 'failed', status: 'failed', totalMinor: 0 }),
      makeQuote({ id: 'expensive', totalMinor: 2500 }),
      makeQuote({ id: 'cheap', totalMinor: 1200 }),
    ]);
    expect(sorted.map((quote) => quote.id)).toEqual(['cheap', 'expensive', 'failed']);
  });
});

describe('LogisticsPage', () => {
  it('parses hash params, activates the matching connection, and sends quote params', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-2&externalOrderId=EXT-42');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsLogisticsService.CreateQuoteRequest': (...args: unknown[]) => {
        const input = args[0] as Record<string, unknown>;
        return {
          request: makeRequest({ weightGrams: input.weightGrams }),
          quotes: [],
        };
      },
    });

    renderPage();

    expect(await screen.findByText('Current order: EXT-42')).toBeInTheDocument();
    const trigger = await screen.findByRole('combobox', { name: 'Connection' });
    expect(trigger).toHaveTextContent('Shop Two');
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 100,
      offset: 0,
    });

    fireEvent.change(screen.getByLabelText('Origin JSON (optional)'), {
      target: { value: '{"country":"US"}' },
    });
    fireEvent.change(screen.getByLabelText('Destination JSON (optional)'), {
      target: { value: '{"country":"CN"}' },
    });
    fireEvent.change(screen.getByLabelText('Dimensions JSON (optional)'), {
      target: { value: '{"length":10}' },
    });
    fireEvent.change(screen.getByLabelText('Requirements JSON (optional)'), {
      target: { value: '{"speed":"fast"}' },
    });
    await requestQuote(user, '500');

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.CreateQuoteRequest', {
        connectionId: 'conn-2',
        externalOrderId: 'EXT-42',
        weightGrams: 500,
        originJson: '{"country":"US"}',
        destinationJson: '{"country":"CN"}',
        dimensionsJson: '{"length":10}',
        requirementsJson: '{"speed":"fast"}',
      }),
    );
    for (const removed of [
      'GetLogisticsState',
      'ListQuotes',
      'SelectQuote',
      'SaveShipment',
      'PushShipment',
    ]) {
      expect(bindingInvokeMock).not.toHaveBeenCalledWith(
        `OpsLogisticsService.${removed}`,
        expect.anything(),
      );
    }
  });

  it('lets users select a connection manually when entering without hash params', async () => {
    const user = userEvent.setup();
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 300 }),
        quotes: [],
      }),
    });

    renderPage();

    const trigger = await screen.findByRole('combobox', { name: 'Connection' });
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: 'Shop Two' }));
    expect(trigger).toHaveTextContent('Shop Two');

    await requestQuote(user, '300');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.CreateQuoteRequest', {
        connectionId: 'conn-2',
        weightGrams: 300,
      }),
    );
  });

  it('validates weight as a positive integer and JSON fields before calling IPC', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(
      screen.getByText('Weight must be a positive whole number greater than 0.'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Weight (grams)'), '0');
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(
      screen.getByText('Weight must be a positive whole number greater than 0.'),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Weight (grams)'), { target: { value: '1.5' } });
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(
      screen.getByText('Weight must be a positive whole number greater than 0.'),
    ).toBeInTheDocument();

    await requestQuote(user, '500', { originJson: '{invalid-json' });
    expect(screen.getByText('Enter valid JSON.')).toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsLogisticsService.CreateQuoteRequest',
      expect.anything(),
    );
  });

  it('shows provider capability errors clearly without fabricating quotes', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => {
        throw Object.assign(new Error('no shipping rate providers configured'), {
          code: 'CAPABILITY_UNAVAILABLE',
          retryable: false,
        });
      },
    });
    renderPage();

    await requestQuote(user);

    expect(await screen.findByText('CAPABILITY_UNAVAILABLE')).toBeInTheDocument();
    expect(screen.getByText('no shipping rate providers configured')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Live shipping quotes' })).not.toBeInTheDocument();
    expect(screen.queryByText('USD 0.00')).not.toBeInTheDocument();
  });

  it('sorts quotes, hides failed 0.00 totals, and disables expired or failed selection', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ requestedAt: '2026-12-18T10:00:00.000Z', weightGrams: 500 }),
        quotes: [
          makeQuote({
            id: 'expensive',
            carrierName: 'UPS',
            provider: 'provider-b',
            serviceCode: 'express',
            totalMinor: 2500,
          }),
          makeQuote({
            id: 'failed',
            carrierName: 'Broken Carrier',
            status: 'failed',
            totalMinor: 0,
            warning: 'provider timeout',
          }),
          makeQuote({
            id: 'expired-date',
            carrierName: 'Old Date',
            totalMinor: 900,
            validUntil: PAST,
          }),
          makeQuote({
            id: 'expired-status',
            carrierName: 'Old Status',
            totalMinor: 950,
            status: 'expired',
          }),
          makeQuote({
            id: 'empty-date',
            carrierName: 'Empty Date',
            totalMinor: 800,
            validUntil: '   ',
          }),
          makeQuote({
            id: 'invalid-date',
            carrierName: 'Invalid Date',
            totalMinor: 700,
            validUntil: 'not-a-date',
          }),
          makeQuote({
            id: 'cheap',
            carrierName: 'USPS',
            provider: 'provider-a',
            serviceCode: 'ground',
            totalMinor: 1200,
            etaMinDays: 2,
            etaMaxDays: 5,
            breakdownJson: JSON.stringify({ base: 1000, fuel: 200 }),
            validUntil: FUTURE,
          }),
        ],
      }),
    });
    renderPage();

    await requestQuote(user);

    await screen.findByText('2026-12-18T10:00:00.000Z');
    const list = screen.getByRole('list', { name: 'Live shipping quotes' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((row) => row.getAttribute('data-testid'))).toEqual([
      'quote-row-invalid-date',
      'quote-row-empty-date',
      'quote-row-expired-date',
      'quote-row-expired-status',
      'quote-row-cheap',
      'quote-row-expensive',
      'quote-row-failed',
    ]);

    const failedRow = screen.getByTestId('quote-row-failed');
    expect(within(failedRow).getByText('provider timeout')).toBeInTheDocument();
    expect(within(failedRow).getByText('Failed')).toBeInTheDocument();
    expect(within(failedRow).queryByText('Expired')).not.toBeInTheDocument();
    expect(within(failedRow).queryByText(/has expired/)).not.toBeInTheDocument();
    expect(within(failedRow).queryByText('USD 0.00')).not.toBeInTheDocument();
    expect(within(failedRow).getByRole('button', { name: 'Select' })).toBeDisabled();

    for (const id of ['expired-date', 'expired-status', 'empty-date', 'invalid-date']) {
      const row = screen.getByTestId(`quote-row-${id}`);
      expect(within(row).getByText('Expired')).toBeInTheDocument();
      expect(within(row).getByRole('button', { name: 'Select' })).toBeDisabled();
    }

    const cheapRow = screen.getByTestId('quote-row-cheap');
    expect(within(cheapRow).getByText('USD 12.00')).toBeInTheDocument();
    expect(within(cheapRow).getByText('2-5 days')).toBeInTheDocument();
    expect(within(cheapRow).getByText(/provider-a/)).toBeInTheDocument();
    expect(within(cheapRow).getByText(/ground/)).toBeInTheDocument();
    expect(within(cheapRow).getByText(/"base": 1000/)).toBeInTheDocument();
    expect(within(cheapRow).getByRole('button', { name: 'Select' })).toBeEnabled();
  });

  it('selects a quote to prefill carrier and pushes fulfillment with the live result', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [makeQuote({ id: 'cheap', carrierName: 'USPS' })],
      }),
      'OpsLogisticsService.PushFulfillment': (...args: unknown[]) => {
        const input = args[0] as Record<string, unknown>;
        return {
          connectionId: input.connectionId,
          externalOrderId: input.externalOrderId,
          platform: 'etsy',
          carrier: input.carrier,
          trackingNumber: input.trackingNumber,
          synced: true,
        };
      },
    });
    renderPage();

    await requestQuote(user);
    const row = await screen.findByTestId('quote-row-cheap');
    await user.click(within(row).getByRole('button', { name: 'Select' }));
    expect(screen.getByLabelText('Carrier')).toHaveValue('USPS');
    expect(screen.getByText(/Selected quote: USPS/)).toBeInTheDocument();

    await user.type(screen.getByLabelText('Tracking number'), 'TRACK-9');
    await user.click(screen.getByRole('button', { name: 'Push to platform' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.PushFulfillment', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1',
        carrier: 'USPS',
        trackingNumber: 'TRACK-9',
      }),
    );
    expect(await screen.findByText('Pushed to platform')).toBeInTheDocument();
    expect(screen.getAllByText('EXT-1').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('TRACK-9')).toBeInTheDocument();
    expect(screen.getByText('true')).toBeInTheDocument();
    expect(screen.getByText(/no local shipment history is saved/i)).toBeInTheDocument();
  });

  it('keeps the form and selected quote when PushFulfillment fails and retries', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    let pushCalls = 0;
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [makeQuote({ id: 'cheap', carrierName: 'USPS' })],
      }),
      'OpsLogisticsService.PushFulfillment': (...args: unknown[]) => {
        const input = args[0] as Record<string, unknown>;
        pushCalls += 1;
        if (pushCalls === 1) {
          throw new BindingError({
            code: 'INTERNAL_ERROR',
            message: 'platform rejected shipment',
            retryable: true,
          });
        }
        return {
          connectionId: input.connectionId,
          externalOrderId: input.externalOrderId,
          platform: 'etsy',
          carrier: input.carrier,
          trackingNumber: input.trackingNumber,
          synced: true,
        };
      },
    });
    renderPage();

    await requestQuote(user);
    const row = await screen.findByTestId('quote-row-cheap');
    await user.click(within(row).getByRole('button', { name: 'Select' }));
    await user.type(screen.getByLabelText('Tracking number'), 'TRACK-7');
    await user.click(screen.getByRole('button', { name: 'Push to platform' }));

    expect(await screen.findByText('platform rejected shipment')).toBeInTheDocument();
    expect(screen.getByLabelText('Carrier')).toHaveValue('USPS');
    expect(screen.getByLabelText('Tracking number')).toHaveValue('TRACK-7');
    expect(
      within(screen.getByTestId('quote-row-cheap')).getByRole('button', { name: 'Selected' }),
    ).toBeInTheDocument();

    const pushButton = screen.getByRole('button', { name: 'Push to platform' });
    expect(pushButton).toBeEnabled();
    await user.click(pushButton);

    await waitFor(() => expect(pushCalls).toBe(2));
    expect(await screen.findByText('Pushed to platform')).toBeInTheDocument();
    const pushCallsArgs = bindingInvokeMock.mock.calls.filter(
      ([path]) => path === 'OpsLogisticsService.PushFulfillment',
    );
    expect(pushCallsArgs).toHaveLength(2);
    expect(pushCallsArgs[0]?.[1]).toEqual(pushCallsArgs[1]?.[1]);
  });

  it('rechecks selected quote expiry with Date.now when pushing', async () => {
    const user = userEvent.setup();
    const baseNow = Date.parse('2026-12-18T00:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [
          makeQuote({
            id: 'short-lived',
            carrierName: 'USPS',
            validUntil: new Date(baseNow + 5_000).toISOString(),
          }),
        ],
      }),
    });
    renderPage();

    await requestQuote(user);
    const row = await screen.findByTestId('quote-row-short-lived');
    await user.click(within(row).getByRole('button', { name: 'Select' }));
    await user.type(screen.getByLabelText('Tracking number'), 'TRACK-1');

    nowSpy.mockReturnValue(baseNow + 10_000);
    await user.click(screen.getByRole('button', { name: 'Push to platform' }));

    expect(
      await screen.findByText(
        'The selected quote has expired. Request fresh quotes and select a valid one.',
      ),
    ).toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsLogisticsService.PushFulfillment',
      expect.anything(),
    );
  });

  it('disables push without context while still allowing an independent quote request', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics');
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [],
      }),
    });
    renderPage();

    expect(await screen.findByText(/No external order is selected/)).toBeInTheDocument();
    const pushButton = screen.getByRole('button', { name: 'Push to platform' });
    expect(pushButton).toBeDisabled();
    expect(screen.getByText(/connectionId and externalOrderId are required/)).toBeInTheDocument();

    await requestQuote(user);
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.CreateQuoteRequest', {
        weightGrams: 500,
      }),
    );
    expect(await screen.findByText('No quotes')).toBeInTheDocument();
  });

  it('reacts to hash changes, switches order context, and shows the no-order prompt', async () => {
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
    });
    renderPage();

    expect(await screen.findByText('Current order: EXT-1')).toBeInTheDocument();
    expect(await screen.findByRole('combobox', { name: 'Connection' })).toHaveTextContent(
      'Shop One',
    );

    act(() => {
      setHash('#/ops/logistics?connectionId=conn-2&externalOrderId=EXT-2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByText('Current order: EXT-2')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Connection' })).toHaveTextContent('Shop Two'),
    );

    act(() => {
      setHash('#/ops/logistics');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByText(/No external order is selected/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Push to platform' })).toBeDisabled();
    expect(screen.getByRole('combobox', { name: 'Connection' })).toHaveTextContent(
      'Select a connection',
    );
  });

  it('shows connection load errors with retry and an empty state linking to stores', async () => {
    setHash('#/ops/logistics');
    let listCalls = 0;
    mockHandlers({
      'OpsStoresService.ListConnections': () => {
        listCalls += 1;
        if (listCalls === 1) {
          throw new Error('connection list down');
        }
        return { connections: [makeConnection()] };
      },
    });
    const first = renderPage();
    expect(await screen.findByText('connection list down')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('combobox', { name: 'Connection' })).toBeInTheDocument();
    first.unmount();

    mockHandlers({
      'OpsStoresService.ListConnections': () => ({ connections: [] }),
    });
    renderPage();
    expect(await screen.findByText('No store connections')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Go to Stores' });
    expect(link).toHaveAttribute('href', '#/ops/stores');
  });

  it('renders Chinese copy for key logistics actions', async () => {
    setHash('#/ops/logistics');
    renderPage('zh-CN');
    expect(await screen.findByRole('button', { name: '获取报价' })).toBeInTheDocument();
    expect(screen.getByText(/当前未指定外部订单/)).toBeInTheDocument();
  });

  it('shows a failed quote status in Chinese without an expired hint', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [
          makeQuote({
            id: 'failed',
            status: 'failed',
            carrierName: 'Broken Carrier',
            totalMinor: 0,
            warning: 'provider timeout',
            validUntil: PAST,
          }),
        ],
      }),
    });
    renderPage('zh-CN');

    fireEvent.change(screen.getByLabelText('重量（克）'), { target: { value: '500' } });
    await user.click(screen.getByRole('button', { name: '获取报价' }));

    const row = await screen.findByTestId('quote-row-failed');
    expect(within(row).getByText('失败')).toBeInTheDocument();
    expect(within(row).queryByText('已过期')).not.toBeInTheDocument();
    expect(within(row).queryByText(/报价已过期/)).not.toBeInTheDocument();
    expect(within(row).getByText('provider timeout')).toBeInTheDocument();
  });

  const BASE_CAPABILITIES = {
    productsRead: true,
    productsWrite: true,
    ordersRead: true,
    ordersDetail: true,
    fulfillmentWrite: true,
    adsRead: false,
  };

  it.each([
    ['false', { ...BASE_CAPABILITIES, fulfillmentWrite: false }],
    [
      'missing',
      {
        productsRead: true,
        productsWrite: true,
        ordersRead: true,
        ordersDetail: true,
        adsRead: false,
      },
    ],
  ])(
    'blocks push when fulfillmentWrite is %s while keeping quote requests available',
    async (_name, capabilities) => {
      const user = userEvent.setup();
      setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
      mockHandlers({
        'OpsStoresService.ListConnections': () => ({
          connections: [makeConnection({ capabilities })],
        }),
        'OpsLogisticsService.CreateQuoteRequest': () => ({
          request: makeRequest({ weightGrams: 500 }),
          quotes: [makeQuote()],
        }),
      });
      renderPage();

      expect(
        await screen.findByText('Fulfillment push is unavailable for this connection'),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/requires the current connection to explicitly support fulfillmentWrite/),
      ).toBeInTheDocument();
      const pushButton = screen.getByRole('button', { name: 'Push to platform' });
      expect(pushButton).toBeDisabled();
      expect(screen.getByLabelText('Carrier')).toBeDisabled();
      expect(screen.getByLabelText('Tracking number')).toBeDisabled();

      await requestQuote(user);
      await waitFor(() =>
        expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.CreateQuoteRequest', {
          connectionId: 'conn-1',
          externalOrderId: 'EXT-1',
          weightGrams: 500,
        }),
      );
      expect(await screen.findByTestId('quote-row-quote-1')).toBeInTheDocument();
      await user.click(pushButton);
      expect(bindingInvokeMock).not.toHaveBeenCalledWith(
        'OpsLogisticsService.PushFulfillment',
        expect.anything(),
      );
    },
  );

  it('resets quote and fulfillment state on context switch and ignores stale quote responses', async () => {
    const user = userEvent.setup();
    const pendingQuote = deferred<{
      request: ReturnType<typeof makeRequest>;
      quotes: ReturnType<typeof makeQuote>[];
    }>();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsLogisticsService.CreateQuoteRequest': () => pendingQuote.promise,
    });
    renderPage();

    expect(await screen.findByText('Current order: EXT-1')).toBeInTheDocument();
    await screen.findByRole('combobox', { name: 'Connection' });
    fireEvent.change(screen.getByLabelText('Weight (grams)'), { target: { value: '500' } });
    fireEvent.change(screen.getByLabelText('Origin JSON (optional)'), {
      target: { value: '{"country":"US"}' },
    });
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));

    act(() => {
      setHash('#/ops/logistics?connectionId=conn-2&externalOrderId=EXT-2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByText('Current order: EXT-2')).toBeInTheDocument();
    expect(screen.getByLabelText('Weight (grams)')).toHaveValue(null);
    expect(screen.getByLabelText('Origin JSON (optional)')).toHaveValue('');

    await act(async () => {
      pendingQuote.resolve({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [makeQuote({ id: 'stale' })],
      });
      await pendingQuote.promise;
    });
    await waitFor(() => expect(screen.queryByTestId('quote-row-stale')).not.toBeInTheDocument());
    expect(screen.queryByRole('list', { name: 'Live shipping quotes' })).not.toBeInTheDocument();
  });

  it('clears externalOrderId and resets state when switching connection manually', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [makeQuote({ id: 'cheap', carrierName: 'USPS' })],
      }),
    });
    renderPage();

    expect(await screen.findByText('Current order: EXT-1')).toBeInTheDocument();
    const trigger = await screen.findByRole('combobox', { name: 'Connection' });
    await requestQuote(user);
    const row = await screen.findByTestId('quote-row-cheap');
    await user.click(within(row).getByRole('button', { name: 'Select' }));
    expect(screen.getByLabelText('Carrier')).toHaveValue('USPS');

    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: 'Shop Two' }));

    expect(await screen.findByText(/No external order is selected/)).toBeInTheDocument();
    expect(window.location.hash).toContain('connectionId=conn-2');
    expect(window.location.hash).not.toContain('externalOrderId');
    expect(screen.getByRole('button', { name: 'Push to platform' })).toBeDisabled();
    expect(screen.queryByTestId('quote-row-cheap')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Carrier')).toHaveValue('');
    expect(screen.getByLabelText('Weight (grams)')).toHaveValue(null);
  });

  it('ignores stale PushFulfillment responses after switching order context', async () => {
    const user = userEvent.setup();
    const pendingPush = deferred<Record<string, unknown>>();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ weightGrams: 500 }),
        quotes: [makeQuote({ id: 'cheap', carrierName: 'USPS' })],
      }),
      'OpsLogisticsService.PushFulfillment': () => pendingPush.promise,
    });
    renderPage();

    expect(await screen.findByText('Current order: EXT-1')).toBeInTheDocument();
    await requestQuote(user);
    const row = await screen.findByTestId('quote-row-cheap');
    await user.click(within(row).getByRole('button', { name: 'Select' }));
    await user.type(screen.getByLabelText('Tracking number'), 'TRACK-OLD');
    await user.click(screen.getByRole('button', { name: 'Push to platform' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.PushFulfillment', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1',
        carrier: 'USPS',
        trackingNumber: 'TRACK-OLD',
      }),
    );

    act(() => {
      setHash('#/ops/logistics?connectionId=conn-2&externalOrderId=EXT-2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByText('Current order: EXT-2')).toBeInTheDocument();
    await act(async () => {
      pendingPush.resolve({
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1',
        platform: 'etsy',
        carrier: 'USPS',
        trackingNumber: 'TRACK-OLD',
        synced: true,
      });
      await pendingPush.promise;
    });

    await waitFor(() => expect(screen.queryByText('Pushed to platform')).not.toBeInTheDocument());
    expect(screen.queryByText('TRACK-OLD')).not.toBeInTheDocument();
    expect(
      bindingInvokeMock.mock.calls.filter(
        ([path]) => path === 'OpsLogisticsService.PushFulfillment',
      ),
    ).toHaveLength(1);
  });

  it('loads and displays a live order summary for quote reference', async () => {
    const pendingOrder = deferred<Record<string, unknown>>();
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({ connections: [makeConnection()] }),
      'OpsOrdersService.GetOrder': () => pendingOrder.promise,
    });
    renderPage();

    expect(await screen.findByText('Loading order summary…')).toBeInTheDocument();
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsOrdersService.GetOrder', {
        connectionId: 'conn-1',
        externalOrderId: 'EXT-1',
      }),
    );
    await act(async () => {
      pendingOrder.resolve(makeOrderSummary('EXT-1', 'Ada Lovelace', 'Ceramic mug'));
      await pendingOrder.promise;
    });

    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(screen.getByText('Ceramic mug')).toBeInTheDocument();
    expect(screen.getByText('Quantity: 2')).toBeInTheDocument();
    expect(screen.getByText('Recipient One')).toBeInTheDocument();
    expect(screen.getByText('123 Secret Street')).toBeInTheDocument();
    expect(screen.getByText('SW1A 1AA')).toBeInTheDocument();
  });

  it('shows an order summary error with retry that recovers', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsOrdersService.GetOrder': () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('summary offline');
        }
        return makeOrderSummary('EXT-1', 'Ada Lovelace', 'Ceramic mug');
      },
    });
    renderPage();

    expect(await screen.findByText('Could not load order summary')).toBeInTheDocument();
    expect(screen.getByText('summary offline')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Ada Lovelace')).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it.each([
    ['ordersRead false', { ...BASE_CAPABILITIES, ordersRead: false }],
    ['ordersDetail false', { ...BASE_CAPABILITIES, ordersDetail: false }],
  ])(
    'shows order summary unavailable without calling GetOrder when %s',
    async (_name, capabilities) => {
      setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
      mockHandlers({
        'OpsStoresService.ListConnections': () => ({
          connections: [makeConnection({ capabilities })],
        }),
      });
      renderPage();

      expect(await screen.findByText('Order summary unavailable')).toBeInTheDocument();
      expect(
        screen.getByText(/does not support order read\/detail capabilities/),
      ).toBeInTheDocument();
      expect(bindingInvokeMock).not.toHaveBeenCalledWith(
        'OpsOrdersService.GetOrder',
        expect.anything(),
      );
    },
  );

  it('ignores stale order summary responses after switching order context', async () => {
    const first = deferred<Record<string, unknown>>();
    const second = deferred<Record<string, unknown>>();
    let calls = 0;
    setHash('#/ops/logistics?connectionId=conn-1&externalOrderId=EXT-1');
    mockHandlers({
      'OpsStoresService.ListConnections': () => ({
        connections: [makeConnection(), makeConnection({ id: 'conn-2', shopName: 'Shop Two' })],
      }),
      'OpsOrdersService.GetOrder': () => {
        calls += 1;
        return calls === 1 ? first.promise : second.promise;
      },
    });
    renderPage();
    await waitFor(() => expect(calls).toBe(1));

    act(() => {
      setHash('#/ops/logistics?connectionId=conn-2&externalOrderId=EXT-2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByText('Current order: EXT-2')).toBeInTheDocument();
    await waitFor(() => expect(calls).toBe(2));

    await act(async () => {
      first.resolve(makeOrderSummary('EXT-1', 'Old Buyer', 'Old Item'));
      await first.promise;
    });
    await waitFor(() => expect(screen.queryByText('Old Buyer')).not.toBeInTheDocument());
    await act(async () => {
      second.resolve(makeOrderSummary('EXT-2', 'New Buyer', 'New Item'));
      await second.promise;
    });
    expect(await screen.findByText('New Buyer')).toBeInTheDocument();
    expect(screen.queryByText('Old Item')).not.toBeInTheDocument();
  });
});
