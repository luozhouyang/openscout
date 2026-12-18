import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  LogisticsPage,
  isQuoteExpired,
  readOrderIdFromHash,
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
    createdAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function makeRequest(overrides: Record<string, unknown> = {}) {
  return {
    id: 'req-1',
    orderId: 'order-1',
    originJson: '{"country":"US"}',
    destinationJson: '{}',
    weightGrams: 500,
    dimensionsJson: '',
    requirementsJson: '',
    status: 'completed',
    requestedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function makeShipment(overrides: Record<string, unknown> = {}) {
  return {
    id: 'ship-1',
    orderId: 'order-1',
    quoteId: 'quote-1',
    carrier: 'USPS',
    trackingNumber: 'TRACK-1',
    status: 'selected',
    shippedAt: '',
    externalSyncStatus: 'pending',
    idempotencyKey: 'idem-1',
    lastError: '',
    createdAt: '2026-12-18T00:00:00.000Z',
    updatedAt: '2026-12-18T00:00:00.000Z',
    ...overrides,
  };
}

function setHash(hash: string) {
  window.history.replaceState(null, '', hash);
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  return render(
    <I18nProvider initialLocale={locale}>
      <LogisticsPage />
    </I18nProvider>,
  );
}

const EMPTY_STATE = { request: null, quotes: [], shipment: null };

function mockLogistics(
  handlers: Record<string, (...args: unknown[]) => unknown> = {},
  state: unknown = EMPTY_STATE,
) {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    if (path === 'OpsLogisticsService.GetLogisticsState') {
      return Promise.resolve(state);
    }
    const handler = handlers[path];
    if (handler !== undefined) {
      return Promise.resolve().then(() => handler(...args));
    }
    return Promise.resolve(undefined);
  });
}

async function createQuotes(
  user: ReturnType<typeof userEvent.setup>,
  quotes: unknown[],
  request = makeRequest(),
) {
  mockLogistics({
    'OpsLogisticsService.CreateQuoteRequest': () => ({ request, quotes }),
  });
  await user.type(screen.getByLabelText('Weight (grams)'), '500');
  await user.click(screen.getByRole('button', { name: 'Get quotes' }));
  await waitFor(() =>
    expect(bindingInvokeMock).toHaveBeenCalledWith(
      'OpsLogisticsService.CreateQuoteRequest',
      expect.any(Object),
    ),
  );
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
  mockLogistics();
  setHash('#/ops/logistics');
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readOrderIdFromHash', () => {
  it('parses orderId from a hash query string', () => {
    expect(readOrderIdFromHash('#/ops/logistics?orderId=order-1')).toBe('order-1');
    expect(readOrderIdFromHash('#/ops/logistics?foo=1&orderId=order%202')).toBe('order 2');
    expect(readOrderIdFromHash('#/ops/logistics')).toBeUndefined();
    expect(readOrderIdFromHash('#/ops/logistics?orderId=')).toBeUndefined();
  });
});

describe('isQuoteExpired', () => {
  const now = Date.parse('2026-12-18T00:00:00.000Z');

  it('treats empty, invalid, expired status and past dates as expired', () => {
    expect(isQuoteExpired(makeQuote({ validUntil: '' }) as never, now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: '   ' }) as never, now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: 'not-a-date' }) as never, now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ status: 'expired' }) as never, now)).toBe(true);
    expect(isQuoteExpired(makeQuote({ validUntil: PAST }) as never, now)).toBe(true);
  });

  it('allows future valid dates that have not expired', () => {
    expect(isQuoteExpired(makeQuote({ validUntil: FUTURE }) as never, now)).toBe(false);
  });
});

describe('LogisticsPage', () => {
  it('shows a hint without calling the backend when orderId is missing', () => {
    renderPage();

    expect(screen.getByText('Missing order ID')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Get quotes' })).not.toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalled();
  });

  it('reads orderId from the hash and reacts to hash changes', () => {
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    expect(screen.getByText('Order ID: order-1')).toBeInTheDocument();

    act(() => {
      setHash('#/ops/logistics?orderId=order-2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });

    expect(screen.getByText('Order ID: order-2')).toBeInTheDocument();
  });

  it('validates weight as a positive whole number before calling IPC', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(screen.getByText('Weight must be a whole number greater than 0.')).toBeInTheDocument();

    await user.type(screen.getByLabelText('Weight (grams)'), '0');
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(screen.getByText('Weight must be a whole number greater than 0.')).toBeInTheDocument();
    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsLogisticsService.CreateQuoteRequest',
      expect.anything(),
    );
  });

  it('creates a quote request with optional fields and displays sorted quotes', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    mockLogistics({
      'OpsLogisticsService.CreateQuoteRequest': () => ({
        request: makeRequest({ id: 'req-9', requestedAt: '2026-12-18T10:00:00.000Z' }),
        quotes: [
          makeQuote({
            id: 'quote-expensive',
            provider: 'provider-b',
            carrierName: 'UPS',
            serviceCode: 'express',
            totalMinor: 2500,
            etaMinDays: 1,
            etaMaxDays: 2,
            breakdownJson: JSON.stringify({ base: 2200, fuel: 300 }),
          }),
          makeQuote({
            id: 'quote-cheap',
            provider: 'provider-a',
            carrierName: 'USPS',
            serviceCode: 'ground',
            totalMinor: 1200,
            etaMinDays: 2,
            etaMaxDays: 5,
            breakdownJson: JSON.stringify({ base: 1000, fuel: 200 }),
          }),
        ],
      }),
    });
    renderPage();

    await user.type(screen.getByLabelText('Weight (grams)'), '500');
    fireEvent.change(screen.getByLabelText('Origin JSON (optional)'), {
      target: { value: '{"country":"US"}' },
    });
    fireEvent.change(screen.getByLabelText('Destination JSON (optional)'), {
      target: { value: '{"country":"CA"}' },
    });
    fireEvent.change(screen.getByLabelText('Dimensions JSON (optional)'), {
      target: { value: '{"length":10}' },
    });
    fireEvent.change(screen.getByLabelText('Requirements JSON (optional)'), {
      target: { value: '{"signature":true}' },
    });
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.CreateQuoteRequest', {
        orderId: 'order-1',
        weightGrams: 500,
        originJson: '{"country":"US"}',
        destinationJson: '{"country":"CA"}',
        dimensionsJson: '{"length":10}',
        requirementsJson: '{"signature":true}',
      }),
    );

    expect(await screen.findByText('req-9')).toBeInTheDocument();
    expect(screen.getByText('2026-12-18T10:00:00.000Z')).toBeInTheDocument();

    const table = screen.getByRole('table', { name: 'Shipping quotes' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    const cheapRow = rows[1]!;
    const expensiveRow = rows[2]!;
    expect(within(cheapRow).getByText('USPS')).toBeInTheDocument();
    expect(within(cheapRow).getByText('provider-a')).toBeInTheDocument();
    expect(within(cheapRow).getByText('ground')).toBeInTheDocument();
    expect(within(cheapRow).getByText('USD 12.00')).toBeInTheDocument();
    expect(within(cheapRow).getByText('2-5 days')).toBeInTheDocument();
    expect(cheapRow).toHaveTextContent('"base": 1000');
    expect(within(cheapRow).getByText(FUTURE)).toBeInTheDocument();
    expect(within(cheapRow).getByText('available')).toBeInTheDocument();

    expect(within(expensiveRow).getByText('UPS')).toBeInTheDocument();
    expect(within(expensiveRow).getByText('USD 25.00')).toBeInTheDocument();
    expect(within(expensiveRow).getByText('1-2 days')).toBeInTheDocument();
  });

  it('shows no quotes state and backend errors verbatim without fabricating quotes', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    let createCalls = 0;
    mockLogistics({
      'OpsLogisticsService.CreateQuoteRequest': () => {
        createCalls += 1;
        if (createCalls === 1) {
          return { request: makeRequest(), quotes: [] };
        }
        return Promise.reject(new Error('no shipping providers configured'));
      },
    });
    renderPage();

    await user.type(screen.getByLabelText('Weight (grams)'), '500');
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(await screen.findByText('No quotes')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(await screen.findByText('no shipping providers configured')).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Shipping quotes' })).not.toBeInTheDocument();
  });

  it('marks expired quotes and disables selecting them', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    await createQuotes(user, [
      makeQuote({ id: 'quote-past', carrierName: 'OldDate', validUntil: PAST, totalMinor: 100 }),
      makeQuote({
        id: 'quote-status',
        carrierName: 'OldStatus',
        status: 'expired',
        validUntil: FUTURE,
        totalMinor: 200,
      }),
      makeQuote({ id: 'quote-valid', carrierName: 'Fresh', validUntil: FUTURE, totalMinor: 300 }),
    ]);

    const table = screen.getByRole('table', { name: 'Shipping quotes' });
    const pastRow = table.querySelector('[data-quote-id="quote-past"]') as HTMLElement;
    const statusRow = table.querySelector('[data-quote-id="quote-status"]') as HTMLElement;
    const validRow = table.querySelector('[data-quote-id="quote-valid"]') as HTMLElement;

    expect(within(pastRow).getByText('Expired')).toBeInTheDocument();
    expect(within(statusRow).getByText('Expired')).toBeInTheDocument();
    expect(within(pastRow).getByRole('button', { name: 'Select OldDate ground' })).toBeDisabled();
    expect(
      within(statusRow).getByRole('button', { name: 'Select OldStatus ground' }),
    ).toBeDisabled();
    expect(within(pastRow).getByText(/Request fresh quotes/)).toBeInTheDocument();
    expect(within(validRow).getByRole('button', { name: 'Select Fresh ground' })).toBeEnabled();
  });

  it('shows failed quote warning instead of a fake zero total and sorts failures last', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    await createQuotes(user, [
      makeQuote({
        id: 'quote-failed',
        carrierName: 'FailedCarrier',
        serviceCode: 'bad',
        status: 'failed',
        totalMinor: 0,
        warning: 'Carrier rejected shipment',
      }),
      makeQuote({
        id: 'quote-expensive',
        carrierName: 'UPS',
        serviceCode: 'express',
        totalMinor: 2500,
      }),
      makeQuote({
        id: 'quote-cheap',
        carrierName: 'USPS',
        serviceCode: 'ground',
        totalMinor: 1200,
      }),
    ]);

    const table = await screen.findByRole('table', { name: 'Shipping quotes' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(4);
    expect(within(rows[1]!).getByText('USPS')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('UPS')).toBeInTheDocument();
    expect(within(rows[3]!).getByText('FailedCarrier')).toBeInTheDocument();

    const failedRow = table.querySelector('[data-quote-id="quote-failed"]') as HTMLElement;
    expect(within(failedRow).getByText('Carrier rejected shipment')).toBeInTheDocument();
    expect(within(failedRow).queryByText('USD 0.00')).not.toBeInTheDocument();
    expect(
      within(failedRow).getByRole('button', { name: 'Select FailedCarrier bad' }),
    ).toBeDisabled();
  });

  it('re-checks expiration at click time so a stale quote cannot be selected', async () => {
    const user = userEvent.setup();
    const now = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    await createQuotes(user, [makeQuote({ validUntil: new Date(now + 60_000).toISOString() })]);
    const selectButton = await screen.findByRole('button', { name: 'Select USPS ground' });
    expect(selectButton).toBeEnabled();

    nowSpy.mockReturnValue(now + 120_000);
    await user.click(selectButton);

    expect(bindingInvokeMock).not.toHaveBeenCalledWith(
      'OpsLogisticsService.SelectQuote',
      expect.anything(),
    );
  });

  it('selects a quote with orderId and quoteId and shows the returned shipment', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();
    await createQuotes(user, [makeQuote({ id: 'quote-1' })]);

    mockLogistics({
      'OpsLogisticsService.SelectQuote': () =>
        makeShipment({ id: 'ship-selected', carrier: 'USPS' }),
    });

    await user.click(screen.getByRole('button', { name: 'Select USPS ground' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.SelectQuote', {
        orderId: 'order-1',
        quoteId: 'quote-1',
      }),
    );
    expect(await screen.findByText('Quote selected')).toBeInTheDocument();
    expect(screen.getByText('ship-selected')).toBeInTheDocument();
    expect(screen.getByLabelText('Carrier')).toHaveValue('USPS');
  });

  it('refreshes quotes with the quote request id', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();
    await createQuotes(user, [makeQuote({ id: 'quote-1', carrierName: 'USPS' })]);

    mockLogistics({
      'OpsLogisticsService.ListQuotes': () => ({
        request: makeRequest({ id: 'req-1' }),
        quotes: [makeQuote({ id: 'quote-2', carrierName: 'DHL', totalMinor: 900 })],
      }),
    });

    await user.click(screen.getByRole('button', { name: 'Refresh quotes' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.ListQuotes', {
        id: 'req-1',
      }),
    );
    expect(await screen.findByText('DHL')).toBeInTheDocument();
    expect(screen.getByText('USD 9.00')).toBeInTheDocument();
  });

  it('saves a shipment with carrier and tracking number', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    mockLogistics({
      'OpsLogisticsService.SaveShipment': () =>
        makeShipment({
          id: 'ship-saved',
          quoteId: '',
          carrier: 'DHL',
          trackingNumber: 'TRK-123',
          status: 'pending',
          externalSyncStatus: 'not_synced',
        }),
    });

    await user.type(screen.getByLabelText('Carrier'), 'DHL');
    await user.type(screen.getByLabelText('Tracking number'), 'TRK-123');
    await user.click(screen.getByRole('button', { name: 'Save shipment' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.SaveShipment', {
        orderId: 'order-1',
        carrier: 'DHL',
        trackingNumber: 'TRK-123',
      }),
    );
    expect(await screen.findByText('Shipment saved')).toBeInTheDocument();
    expect(screen.getByText('ship-saved')).toBeInTheDocument();
  });

  it('pushes a saved shipment and displays the returned sync status', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    let pushCalls = 0;
    mockLogistics({
      'OpsLogisticsService.SaveShipment': () => makeShipment({ id: 'ship-push' }),
      'OpsLogisticsService.PushShipment': () => {
        pushCalls += 1;
        return makeShipment({
          id: 'ship-push',
          status: 'shipped',
          externalSyncStatus: 'synced',
          shippedAt: '2026-12-18T12:00:00.000Z',
        });
      },
    });

    await user.type(screen.getByLabelText('Carrier'), 'USPS');
    await user.type(screen.getByLabelText('Tracking number'), 'TRACK-1');
    await user.click(screen.getByRole('button', { name: 'Save shipment' }));
    await screen.findByText('ship-push');

    await user.click(screen.getByRole('button', { name: 'Push to platform' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.PushShipment', {
        id: 'ship-push',
      }),
    );
    expect(await screen.findByText('Platform sync status: synced')).toBeInTheDocument();
    expect(screen.getByText('synced')).toBeInTheDocument();
    expect(pushCalls).toBe(1);
  });

  it('keeps the shipment record and surfaces a redacted error when pushing fails', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();

    mockLogistics({
      'OpsLogisticsService.SaveShipment': () =>
        makeShipment({ id: 'ship-keep', trackingNumber: 'TRK-KEEP' }),
      'OpsLogisticsService.PushShipment': () =>
        Promise.reject(
          Object.assign(new Error('Bearer super-secret-token was rejected'), {
            code: 'CAPABILITY_UNAVAILABLE',
          }),
        ),
    });

    await user.type(screen.getByLabelText('Carrier'), 'USPS');
    await user.type(screen.getByLabelText('Tracking number'), 'TRK-KEEP');
    await user.click(screen.getByRole('button', { name: 'Save shipment' }));
    await screen.findByText('ship-keep');

    await user.click(screen.getByRole('button', { name: 'Push to platform' }));

    expect(await screen.findByText('CAPABILITY_UNAVAILABLE')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] was rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByText('ship-keep')).toBeInTheDocument();
    expect(screen.getByLabelText('Tracking number')).toHaveValue('TRK-KEEP');
  });

  it('restores existing request, quotes and a failed shipment on initial load and retries push', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    mockLogistics(
      {
        'OpsLogisticsService.PushShipment': () =>
          makeShipment({
            id: 'ship-failed',
            carrier: 'UPS',
            trackingNumber: 'TRK-FAIL',
            status: 'shipped',
            externalSyncStatus: 'synced',
            lastError: '',
          }),
      },
      {
        request: makeRequest({ id: 'req-existing' }),
        quotes: [makeQuote({ id: 'quote-existing', carrierName: 'DHL', totalMinor: 1500 })],
        shipment: makeShipment({
          id: 'ship-failed',
          carrier: 'UPS',
          trackingNumber: 'TRK-FAIL',
          status: 'selected',
          externalSyncStatus: 'failed',
          lastError: 'platform rejected tracking',
        }),
      },
    );
    renderPage();

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.GetLogisticsState', {
        id: 'order-1',
      }),
    );
    expect(await screen.findByText('req-existing')).toBeInTheDocument();
    expect(screen.getByText('DHL')).toBeInTheDocument();
    expect(screen.getByText('USD 15.00')).toBeInTheDocument();
    expect(screen.getByText('ship-failed')).toBeInTheDocument();
    expect(screen.getByLabelText('Carrier')).toHaveValue('UPS');
    expect(screen.getByLabelText('Tracking number')).toHaveValue('TRK-FAIL');
    expect(screen.getByText('failed')).toBeInTheDocument();
    expect(screen.getByText('platform rejected tracking')).toBeInTheDocument();

    const pushButton = screen.getByRole('button', { name: 'Push to platform' });
    expect(pushButton).toBeEnabled();
    await user.click(pushButton);

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsLogisticsService.PushShipment', {
        id: 'ship-failed',
      }),
    );
    expect(await screen.findByText('Platform sync status: synced')).toBeInTheDocument();
    expect(screen.queryByText('platform rejected tracking')).not.toBeInTheDocument();
  });

  it('shows a restore error with retry and loads the logistics state after retrying', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    let attempts = 0;
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsLogisticsService.GetLogisticsState') {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(new Error('logistics backend down'));
        }
        return Promise.resolve({
          request: makeRequest({ id: 'req-retry' }),
          quotes: [makeQuote({ id: 'quote-retry' })],
          shipment: makeShipment({ id: 'ship-retry' }),
        });
      }
      return Promise.resolve(undefined);
    });
    renderPage();

    expect(await screen.findByText('logistics backend down')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('req-retry')).toBeInTheDocument();
    expect(screen.getByText('ship-retry')).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it('shows loading and existing empty states when no logistics records exist yet', async () => {
    setHash('#/ops/logistics?orderId=order-1');
    let resolveRestore: (value: unknown) => void = () => {};
    const restorePromise = new Promise((resolve) => {
      resolveRestore = resolve;
    });
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsLogisticsService.GetLogisticsState') {
        return restorePromise;
      }
      return Promise.resolve(undefined);
    });
    renderPage();

    expect(screen.getByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    await act(async () => {
      resolveRestore(EMPTY_STATE);
      await restorePromise;
    });
    expect(screen.getByText('No quote request has been created yet.')).toBeInTheDocument();
    expect(screen.getByText('No quote request yet')).toBeInTheDocument();
    expect(screen.getByText('No shipment record yet.')).toBeInTheDocument();
  });

  it('does not overwrite a newly created quote result when an earlier restore resolves late', async () => {
    const user = userEvent.setup();
    setHash('#/ops/logistics?orderId=order-1');
    let resolveRestore: (value: unknown) => void = () => {};
    const restorePromise = new Promise((resolve) => {
      resolveRestore = resolve;
    });
    bindingInvokeMock.mockImplementation((path: string) => {
      if (path === 'OpsLogisticsService.GetLogisticsState') {
        return restorePromise;
      }
      if (path === 'OpsLogisticsService.CreateQuoteRequest') {
        return Promise.resolve({
          request: makeRequest({ id: 'req-created' }),
          quotes: [makeQuote({ id: 'quote-created', carrierName: 'Fresh' })],
        });
      }
      return Promise.resolve(undefined);
    });
    renderPage();

    await user.type(screen.getByLabelText('Weight (grams)'), '500');
    await user.click(screen.getByRole('button', { name: 'Get quotes' }));
    expect(await screen.findByText('req-created')).toBeInTheDocument();
    expect(screen.getByText('Fresh')).toBeInTheDocument();

    await act(async () => {
      resolveRestore({
        request: makeRequest({ id: 'req-stale' }),
        quotes: [makeQuote({ id: 'quote-stale', carrierName: 'Stale' })],
        shipment: makeShipment({ id: 'ship-stale', carrier: 'OLD' }),
      });
      await restorePromise;
    });

    expect(screen.getByText('req-created')).toBeInTheDocument();
    expect(screen.getByText('Fresh')).toBeInTheDocument();
    expect(screen.queryByText('req-stale')).not.toBeInTheDocument();
    expect(screen.queryByText('Stale')).not.toBeInTheDocument();
    expect(screen.queryByText('ship-stale')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Carrier')).toHaveValue('');
  });

  it('ignores a stale order response after orderId changes in the hash', async () => {
    const resolvers: Record<string, (value: unknown) => void> = {};
    bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
      if (path === 'OpsLogisticsService.GetLogisticsState') {
        const id = (args[0] as { id: string }).id;
        return new Promise((resolve) => {
          resolvers[id] = resolve;
        });
      }
      return Promise.resolve(undefined);
    });
    setHash('#/ops/logistics?orderId=order-1');
    renderPage();
    await waitFor(() => expect(resolvers['order-1']).toBeDefined());

    act(() => {
      setHash('#/ops/logistics?orderId=order-2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    await waitFor(() => expect(resolvers['order-2']).toBeDefined());

    await act(async () => {
      resolvers['order-1']!({
        request: makeRequest({ id: 'req-order-1', orderId: 'order-1' }),
        quotes: [makeQuote()],
        shipment: makeShipment({ orderId: 'order-1' }),
      });
      await Promise.resolve();
    });
    expect(screen.queryByText('req-order-1')).not.toBeInTheDocument();

    await act(async () => {
      resolvers['order-2']!({
        request: makeRequest({ id: 'req-order-2', orderId: 'order-2' }),
        quotes: [makeQuote()],
        shipment: null,
      });
      await Promise.resolve();
    });
    expect(await screen.findByText('req-order-2')).toBeInTheDocument();
  });

  it('renders Chinese labels through the i18n provider', () => {
    setHash('#/ops/logistics?orderId=order-1');
    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '物流' })).toBeInTheDocument();
    expect(screen.getByLabelText('重量（克）')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '获取报价' })).toBeInTheDocument();
  });
});
