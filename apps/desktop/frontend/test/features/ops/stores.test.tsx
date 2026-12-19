import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StoresPage } from '../../../src/features/ops/stores/page';
import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';

const { bindingInvokeMock, openUrlMock } = vi.hoisted(() => ({
  bindingInvokeMock: vi.fn(),
  openUrlMock: vi.fn(),
}));

vi.mock('@wailsio/runtime', () => ({ Browser: { OpenURL: openUrlMock } }));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const CAPABILITIES = {
  productsRead: true,
  productsWrite: true,
  productsCreate: true,
  ordersRead: true,
  ordersDetail: true,
  fulfillmentWrite: true,
  adsRead: false,
};

const WOO_FIELDS = [
  {
    key: 'baseUrl',
    label: 'Store URL',
    type: 'url',
    required: true,
    secret: false,
    placeholder: 'https://shop.example.com',
  },
  {
    key: 'consumerKey',
    label: 'Consumer key',
    type: 'text',
    required: true,
    secret: false,
  },
  {
    key: 'consumerSecret',
    label: 'Consumer secret',
    type: 'password',
    required: true,
    secret: true,
  },
  {
    key: 'region',
    label: 'Region',
    type: 'select',
    required: true,
    secret: false,
    options: [
      { value: 'us', label: 'United States' },
      { value: 'eu', label: 'Europe' },
    ],
  },
];

const AMAZON_FIELDS = [
  {
    key: 'sellerId',
    label: 'Seller ID',
    type: 'text',
    required: true,
    secret: false,
  },
  {
    key: 'clientId',
    label: 'Client ID',
    type: 'text',
    required: true,
    secret: false,
  },
  {
    key: 'clientSecret',
    label: 'Client Secret',
    type: 'password',
    required: true,
    secret: true,
  },
  {
    key: 'refreshToken',
    label: 'Refresh Token',
    type: 'password',
    required: true,
    secret: true,
  },
  {
    key: 'accessKeyId',
    label: 'Access Key ID',
    type: 'text',
    required: true,
    secret: false,
  },
  {
    key: 'secretAccessKey',
    label: 'Secret Access Key',
    type: 'password',
    required: true,
    secret: true,
  },
  {
    key: 'region',
    label: 'Region',
    type: 'select',
    required: true,
    secret: false,
    options: [
      { value: 'na', label: 'North America' },
      { value: 'eu', label: 'Europe' },
    ],
  },
  {
    key: 'marketplaceId',
    label: 'Marketplace ID',
    type: 'text',
    required: true,
    secret: false,
    placeholder: 'ATVPDKIKX0DER',
  },
];

const AMAZON_PLATFORM = {
  platform: 'amazon',
  displayName: 'Amazon',
  available: true,
  unavailableReason: '',
  authMethods: [
    {
      id: 'credentials',
      label: 'Amazon SP-API credentials',
      kind: 'credentials',
      fields: AMAZON_FIELDS,
      scopes: null,
      helpText: 'Enter Amazon SP-API credentials directly.',
    },
  ],
  capabilities: CAPABILITIES,
};

const CATALOG = [
  {
    platform: 'etsy',
    displayName: 'Etsy',
    available: true,
    unavailableReason: '',
    authMethods: [
      {
        id: 'oauth2',
        label: 'Etsy OAuth',
        kind: 'oauth',
        fields: null,
        scopes: ['listings_r', 'transactions_r'],
        helpText: 'Sign in with Etsy in your browser.',
      },
    ],
    capabilities: CAPABILITIES,
  },
  {
    platform: 'woocommerce',
    displayName: 'WooCommerce',
    available: true,
    unavailableReason: '',
    authMethods: [
      {
        id: 'api_key',
        label: 'WooCommerce API key',
        kind: 'credentials',
        fields: WOO_FIELDS,
        scopes: null,
        helpText: 'Enter store credentials directly.',
      },
    ],
    capabilities: { ...CAPABILITIES, adsRead: false },
  },
  {
    platform: 'shopify',
    displayName: 'Shopify',
    available: false,
    unavailableReason: 'SHOPIFY_API_KEY is not configured',
    authMethods: [
      {
        id: 'oauth2',
        label: 'Shopify OAuth',
        kind: 'oauth',
        fields: null,
        scopes: ['read_products'],
        helpText: '',
      },
    ],
    capabilities: { ...CAPABILITIES, ordersRead: false },
  },
];

const CONNECTED = {
  id: 'conn-1',
  platform: 'etsy',
  authMethod: 'oauth2',
  shopExternalId: 'shop-42',
  shopName: 'Moonlight Studio',
  marketplace: 'US',
  currency: 'USD',
  status: 'connected',
  scopes: ['listings_r', 'transactions_r'],
  capabilities: CAPABILITIES,
  hasCredentials: true,
  lastVerifiedAt: '2026-12-18T10:00:00.000Z',
  lastError: null as string | null,
  createdAt: '2026-12-17T00:00:00.000Z',
  updatedAt: '2026-12-18T10:00:00.000Z',
};

const ERROR_CONNECTION = {
  ...CONNECTED,
  id: 'conn-2',
  platform: 'woocommerce',
  authMethod: 'api_key',
  shopExternalId: 'shop-99',
  shopName: 'Ceramic House',
  marketplace: '',
  status: 'error',
  capabilities: { ...CAPABILITIES, productsWrite: false },
  lastError: 'Bearer super-secret-token expired',
};

const NEEDS_REAUTH = {
  ...CONNECTED,
  id: 'conn-3',
  shopExternalId: 'shop-77',
  shopName: 'Needs Reauth Shop',
  status: 'needs_reauth',
  hasCredentials: false,
  lastVerifiedAt: null,
  lastError: null,
};

const AMAZON_CONNECTION = {
  ...CONNECTED,
  id: 'conn-amazon-1',
  platform: 'amazon',
  authMethod: 'credentials',
  shopExternalId: 'A1EXAMPLE123',
  shopName: 'Amazon Store',
  marketplace: 'US',
  scopes: [],
  capabilities: CAPABILITIES,
};

const AWAITING_OAUTH_STEP = {
  flowId: 'flow-oauth',
  platform: 'etsy',
  status: 'awaiting_oauth',
  stepType: 'oauth_authorize',
  authorizeUrl: 'https://www.etsy.com/oauth/connect?state=abc',
  scopes: ['listings_r', 'transactions_r'],
  fields: null,
  options: null,
  connection: null,
  errorCode: '',
  errorMessage: '',
};

interface InvokeHandlers {
  catalog?: () => unknown;
  connections?: (input: unknown) => unknown;
  update?: (input: unknown) => unknown;
  remove?: (input: unknown) => unknown;
  verify?: (input: unknown) => unknown;
  reauthorize?: (input: unknown) => unknown;
  start?: (input: unknown) => unknown;
  continueFlow?: (input: unknown) => unknown;
  getSession?: (input: unknown) => unknown;
  cancel?: (input: unknown) => unknown;
  credentials?: (input: unknown) => unknown;
}

function setupInvoke(handlers: InvokeHandlers = {}): void {
  bindingInvokeMock.mockImplementation((path: string, ...args: unknown[]) => {
    switch (path) {
      case 'OpsStoresService.GetPlatformCatalog':
        return handlers.catalog ? handlers.catalog() : Promise.resolve(CATALOG);
      case 'OpsStoresService.ListConnections':
        return handlers.connections
          ? handlers.connections(args[0])
          : Promise.resolve({ connections: [CONNECTED], total: 1 });
      case 'OpsStoresService.UpdateConnection':
        return handlers.update ? handlers.update(args[0]) : Promise.resolve(CONNECTED);
      case 'OpsStoresService.UpdateConnectionCredentials':
        return handlers.credentials ? handlers.credentials(args[0]) : Promise.resolve(CONNECTED);
      case 'OpsStoresService.DeleteConnection':
        return handlers.remove ? handlers.remove(args[0]) : Promise.resolve(true);
      case 'OpsStoresService.VerifyConnection':
        return handlers.verify ? handlers.verify(args[0]) : Promise.resolve(CONNECTED);
      case 'OpsStoresService.ReauthorizeConnection':
        return handlers.reauthorize
          ? handlers.reauthorize(args[0])
          : Promise.resolve(AWAITING_OAUTH_STEP);
      case 'OpsStoresService.StartConnect':
        return handlers.start ? handlers.start(args[0]) : Promise.resolve(AWAITING_OAUTH_STEP);
      case 'OpsStoresService.ContinueConnect':
        return handlers.continueFlow ? handlers.continueFlow(args[0]) : Promise.resolve(undefined);
      case 'OpsStoresService.GetConnectSession':
        return handlers.getSession ? handlers.getSession(args[0]) : Promise.resolve(undefined);
      case 'OpsStoresService.CancelConnect':
        return handlers.cancel ? handlers.cancel(args[0]) : Promise.resolve(true);
      default:
        return Promise.resolve(undefined);
    }
  });
}

function callsFor(path: string): unknown[][] {
  return bindingInvokeMock.mock.calls.filter(([callPath]) => callPath === path);
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale}>
        <StoresPage />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  bindingInvokeMock.mockReset();
  openUrlMock.mockReset();
  window.localStorage.clear();
});

afterEach(() => {
  // Flush jsdom's rendering-update interval so requestAnimationFrame callbacks
  // keep working for Base UI selects after fake-timer tests.
  if (vi.isFakeTimers()) {
    vi.advanceTimersByTime(20);
  }
  vi.useRealTimers();
});

describe('StoresPage', () => {
  it('renders the platform catalog, disables unavailable platforms, and explains why', async () => {
    setupInvoke({ connections: () => Promise.resolve({ connections: [], total: 0 }) });
    renderPage();

    expect(await screen.findByText('Platform authorization')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Shopify' })).toBeInTheDocument();
    expect(screen.getByText('Etsy OAuth')).toBeInTheDocument();
    expect(screen.getByText('WooCommerce API key')).toBeInTheDocument();
    expect(screen.getByText('SHOPIFY_API_KEY is not configured')).toBeInTheDocument();

    const shopifyButton = screen.getByRole('button', { name: 'Connect Shopify' });
    expect(shopifyButton).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Connect Etsy' })).toBeEnabled();
    expect(screen.getAllByText('productsRead').length).toBeGreaterThan(0);
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.GetPlatformCatalog');
  });

  it('handles a null platform catalog without crashing', async () => {
    setupInvoke({
      catalog: () => Promise.resolve(null),
      connections: () => Promise.resolve({ connections: [], total: 0 }),
    });
    renderPage();

    expect(await screen.findByText('No platform connectors are available.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Connect store' })).toBeDisabled();
  });

  it('shows an empty connections state and calls ListConnections with the default page size', async () => {
    setupInvoke({ connections: () => Promise.resolve({ connections: [], total: 0 }) });
    renderPage();

    expect(await screen.findByText('No store connections yet')).toBeInTheDocument();
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
      limit: 20,
      offset: 0,
    });
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('renders Chinese copy for the stores page', async () => {
    setupInvoke({ connections: () => Promise.resolve({ connections: [], total: 0 }) });
    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '店铺' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '连接店铺' })).toBeInTheDocument();
    expect(await screen.findByText('还没有店铺连接')).toBeInTheDocument();
  });

  it('lists connection details, statuses, capabilities, credentials, and redacted errors', async () => {
    setupInvoke({
      connections: () =>
        Promise.resolve({ connections: [CONNECTED, ERROR_CONNECTION, NEEDS_REAUTH], total: 3 }),
    });
    renderPage();

    const table = await screen.findByRole('table', { name: 'Store connections' });
    expect(within(table).getByText('Moonlight Studio')).toBeInTheDocument();
    expect(within(table).getByText('shop-42')).toBeInTheDocument();
    expect(within(table).getAllByText('US').length).toBeGreaterThanOrEqual(1);
    expect(within(table).getAllByText('oauth2').length).toBe(2);
    expect(within(table).getByText('api_key')).toBeInTheDocument();
    expect(within(table).getByText('Connected')).toBeInTheDocument();
    expect(within(table).getByText('Error')).toBeInTheDocument();
    expect(within(table).getByText('Needs re-authorization')).toBeInTheDocument();
    expect(within(table).getAllByLabelText('productsRead: supported').length).toBeGreaterThan(0);
    expect(within(table).getAllByLabelText('productsCreate: supported').length).toBeGreaterThan(0);
    expect(within(table).getAllByLabelText('adsRead: not supported').length).toBeGreaterThan(0);
    expect(within(table).getAllByText('Configured').length).toBe(2);
    expect(within(table).getByText('Missing')).toBeInTheDocument();
    expect(within(table).getAllByText('2026-12-18T10:00:00.000Z').length).toBe(2);
    expect(within(table).getByText('Bearer [REDACTED] expired')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(
      within(table).getByRole('button', { name: 'Re-authorize Needs Reauth Shop' }),
    ).toBeInTheDocument();
  });

  it('edits a connection display name through UpdateConnection and refetches', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED], total: 1 }),
      update: () => Promise.resolve({ ...CONNECTED, shopName: 'Renamed Shop' }),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Edit Moonlight Studio' }));
    expect(screen.getByText('Edit store display name')).toBeInTheDocument();
    const input = screen.getByLabelText('Shop name');
    expect(input).toHaveValue('Moonlight Studio');
    await user.clear(input);
    await user.type(input, 'Renamed Shop');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.UpdateConnection', {
        id: 'conn-1',
        shopName: 'Renamed Shop',
      }),
    );
    expect(await screen.findByText('Store connection “Renamed Shop” saved.')).toBeInTheDocument();
    await waitFor(() =>
      expect(callsFor('OpsStoresService.ListConnections').length).toBeGreaterThanOrEqual(2),
    );
  });

  it('verifies a connection, shows the result, and refetches', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED], total: 1 }),
      verify: () => Promise.resolve({ ...CONNECTED, lastVerifiedAt: '2026-12-18T12:00:00.000Z' }),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Verify Moonlight Studio' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.VerifyConnection', {
        id: 'conn-1',
      }),
    );
    expect(await screen.findByText('Connection verified')).toBeInTheDocument();
    expect(
      screen.getByText('Connection “Moonlight Studio” verified successfully.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(callsFor('OpsStoresService.ListConnections').length).toBeGreaterThanOrEqual(2),
    );
  });

  it('deletes a connection only after confirmation and refetches', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [CONNECTED], total: 1 }),
      remove: () => Promise.resolve(true),
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Delete Moonlight Studio' }));
    expect(bindingInvokeMock).not.toHaveBeenCalledWith('OpsStoresService.DeleteConnection', {
      id: 'conn-1',
    });

    await user.click(screen.getByRole('button', { name: 'Confirm delete Moonlight Studio' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.DeleteConnection', {
        id: 'conn-1',
      }),
    );
    expect(
      await screen.findByText('Store connection “Moonlight Studio” deleted.'),
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(callsFor('OpsStoresService.ListConnections').length).toBeGreaterThanOrEqual(2),
    );
  });

  it('validates dynamic credential fields and submits StartConnect/ContinueConnect values', async () => {
    const user = userEvent.setup();
    let flowStep: unknown;
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(flowStep ?? AWAITING_OAUTH_STEP),
      continueFlow: () =>
        Promise.resolve({
          flowId: 'flow-cred',
          platform: 'woocommerce',
          status: 'failed',
          stepType: 'failed',
          authorizeUrl: '',
          scopes: null,
          fields: null,
          options: null,
          connection: null,
          errorCode: 'invalid_credentials',
          errorMessage: 'Bearer super-secret-token rejected',
        }),
    });
    flowStep = {
      flowId: 'flow-cred',
      platform: 'woocommerce',
      status: 'awaiting_credentials',
      stepType: 'credentials',
      authorizeUrl: '',
      scopes: null,
      fields: WOO_FIELDS,
      options: null,
      connection: null,
      errorCode: '',
      errorMessage: '',
    };
    renderPage();

    await screen.findByRole('button', { name: 'Connect WooCommerce' });
    await user.click(screen.getByRole('button', { name: 'Connect WooCommerce' }));
    expect(screen.getByText('Connect a store')).toBeInTheDocument();

    expect(screen.getByLabelText('Consumer secret')).toHaveAttribute('type', 'password');

    await user.click(screen.getByRole('button', { name: 'Start connection' }));
    expect(await screen.findByText('Store URL is required.')).toBeInTheDocument();
    expect(screen.getByText('Consumer key is required.')).toBeInTheDocument();
    expect(callsFor('OpsStoresService.StartConnect').length).toBe(0);

    await user.type(screen.getByLabelText('Store URL'), 'https://shop.example.com');
    await user.type(screen.getByLabelText('Consumer key'), 'ck_demo');
    await user.type(screen.getByLabelText('Consumer secret'), 'cs_demo');
    await user.selectOptions(screen.getByLabelText('Region'), 'us');
    await user.click(screen.getByRole('button', { name: 'Start connection' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.StartConnect', {
        platform: 'woocommerce',
        authMethod: 'api_key',
        credentials: {
          baseUrl: 'https://shop.example.com',
          consumerKey: 'ck_demo',
          consumerSecret: 'cs_demo',
          region: 'us',
        },
      }),
    );

    await screen.findByRole('button', { name: 'Verify and connect' });
    await user.click(screen.getByRole('button', { name: 'Verify and connect' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ContinueConnect', {
        flowId: 'flow-cred',
        values: {
          baseUrl: 'https://shop.example.com',
          consumerKey: 'ck_demo',
          consumerSecret: 'cs_demo',
          region: 'us',
        },
      }),
    );

    expect(await screen.findByText('Connection failed')).toBeInTheDocument();
    expect(screen.getByText('invalid_credentials')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByText('Connect a store')).toBeInTheDocument();
  });

  it('runs OAuth polling, selects an option, and completes the connection', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    let sessionCalls = 0;
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(AWAITING_OAUTH_STEP),
      getSession: () => {
        sessionCalls += 1;
        return Promise.resolve({
          ...AWAITING_OAUTH_STEP,
          status: 'awaiting_option',
          stepType: 'select_option',
          options: [
            { value: 'shop-1', label: 'Moonlight Studio' },
            { value: 'shop-2', label: 'Second Shop' },
          ],
        });
      },
      continueFlow: () =>
        Promise.resolve({
          flowId: 'flow-oauth',
          platform: 'etsy',
          status: 'completed',
          stepType: 'completed',
          authorizeUrl: '',
          scopes: null,
          fields: null,
          options: null,
          connection: CONNECTED,
          errorCode: '',
          errorMessage: '',
        }),
    });
    renderPage();

    await screen.findByRole('button', { name: 'Connect Etsy' });
    await user.click(screen.getByRole('button', { name: 'Connect Etsy' }));
    expect(screen.getAllByText('listings_r').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Authorize in browser' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.StartConnect', {
        platform: 'etsy',
        authMethod: 'oauth2',
      }),
    );
    const openAuthorize = await screen.findByRole('button', {
      name: 'Open authorization page',
    });
    await user.click(openAuthorize);
    expect(openUrlMock).toHaveBeenCalledWith('https://www.etsy.com/oauth/connect?state=abc');
    expect(screen.getByText(/waiting for the platform callback/i)).toBeInTheDocument();
    expect(sessionCalls).toBe(0);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(sessionCalls).toBe(1);
    expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.GetConnectSession', {
      flowId: 'flow-oauth',
    });

    const optionButton = await screen.findByRole('button', { name: 'Moonlight Studio' });
    await user.click(optionButton);
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ContinueConnect', {
        flowId: 'flow-oauth',
        selectedOption: 'shop-1',
      }),
    );

    expect(
      await screen.findByText('Store connection “Moonlight Studio” completed.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connect a store')).not.toBeInTheDocument());
    await waitFor(() =>
      expect(callsFor('OpsStoresService.ListConnections').length).toBeGreaterThanOrEqual(2),
    );
  });

  it('polls GetConnectSession until the OAuth session completes', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(AWAITING_OAUTH_STEP),
      getSession: () =>
        Promise.resolve({
          flowId: 'flow-oauth',
          platform: 'etsy',
          status: 'completed',
          stepType: 'completed',
          authorizeUrl: '',
          scopes: null,
          fields: null,
          options: null,
          connection: CONNECTED,
          errorCode: '',
          errorMessage: '',
        }),
    });
    renderPage();

    const etsyButton = await screen.findByRole('button', { name: 'Connect Etsy' });
    await act(async () => {
      etsyButton.click();
    });
    const authorize = await screen.findByRole('button', { name: 'Authorize in browser' });
    await act(async () => {
      authorize.click();
    });
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.StartConnect', {
        platform: 'etsy',
        authMethod: 'oauth2',
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(
      await screen.findByText('Store connection “Moonlight Studio” completed.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connect a store')).not.toBeInTheDocument());
  });

  it('cancels an OAuth flow with CancelConnect and stops polling', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(AWAITING_OAUTH_STEP),
      getSession: () => Promise.resolve(AWAITING_OAUTH_STEP),
      cancel: () => Promise.resolve(true),
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Connect Etsy' }));
    await user.click(screen.getByRole('button', { name: 'Authorize in browser' }));
    await screen.findByRole('button', { name: 'Open authorization page' });

    await user.click(screen.getByRole('button', { name: 'Cancel authorization' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.CancelConnect', {
        flowId: 'flow-oauth',
      }),
    );
    expect(
      await screen.findByText('Store connection cancelled. No connection was saved.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Connect a store')).not.toBeInTheDocument();

    const before = callsFor('OpsStoresService.GetConnectSession').length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(callsFor('OpsStoresService.GetConnectSession').length).toBe(before);
  });

  it('re-authorizes a needs_reauth connection through ReauthorizeConnection', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [NEEDS_REAUTH], total: 1 }),
      reauthorize: () => Promise.resolve({ ...AWAITING_OAUTH_STEP, flowId: 'flow-reauth' }),
      cancel: () => Promise.resolve(true),
    });
    renderPage();

    await screen.findByText('Needs Reauth Shop');
    await user.click(screen.getByRole('button', { name: 'Re-authorize Needs Reauth Shop' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ReauthorizeConnection', {
        id: 'conn-3',
      }),
    );
    expect(
      await screen.findByRole('button', { name: 'Open authorization page' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Re-authorize store')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel authorization' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.CancelConnect', {
        flowId: 'flow-reauth',
      }),
    );
  });

  it('shows a catalog load error with retry and recovers', async () => {
    const user = userEvent.setup();
    let attempts = 0;
    setupInvoke({
      catalog: () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('catalog offline');
        }
        return CATALOG;
      },
      connections: () => Promise.resolve({ connections: [], total: 0 }),
    });
    renderPage();

    expect(await screen.findByText('Failed to load platform catalog')).toBeInTheDocument();
    expect(screen.getByText('catalog offline')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Etsy' })).toBeInTheDocument();
    expect(attempts).toBeGreaterThanOrEqual(2);
  });

  it('keeps the OAuth wizard open when CancelConnect returns false', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(AWAITING_OAUTH_STEP),
      getSession: () => Promise.resolve(AWAITING_OAUTH_STEP),
      cancel: () => Promise.resolve(false),
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Connect Etsy' }));
    await user.click(screen.getByRole('button', { name: 'Authorize in browser' }));
    await screen.findByRole('button', { name: 'Open authorization page' });
    await user.click(screen.getByRole('button', { name: 'Cancel authorization' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.CancelConnect', {
        flowId: 'flow-oauth',
      }),
    );
    expect(
      await screen.findByText('Could not cancel the connection flow. Please try again.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open authorization page' })).toBeInTheDocument();
    expect(
      screen.queryByText('Store connection cancelled. No connection was saved.'),
    ).not.toBeInTheDocument();
  });

  it('shows a timeout hint and stops polling when the OAuth session times out', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    let sessionCalls = 0;
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(AWAITING_OAUTH_STEP),
      getSession: () => {
        sessionCalls += 1;
        return Promise.resolve({
          ...AWAITING_OAUTH_STEP,
          status: 'failed',
          stepType: 'failed',
          authorizeUrl: '',
          scopes: null,
          errorCode: 'timeout',
          errorMessage: 'authorization timed out',
        });
      },
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Connect Etsy' }));
    await user.click(screen.getByRole('button', { name: 'Authorize in browser' }));
    await screen.findByRole('button', { name: 'Open authorization page' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(await screen.findByText('Connection failed')).toBeInTheDocument();
    expect(
      screen.getByText('Authorization or connection timed out. Please start again.'),
    ).toBeInTheDocument();
    expect(sessionCalls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(sessionCalls).toBe(1);
  });

  it('stops polling and reports a redacted error when GetConnectSession rejects', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const user = userEvent.setup();
    let sessionCalls = 0;
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(AWAITING_OAUTH_STEP),
      getSession: () => {
        sessionCalls += 1;
        return Promise.reject(new Error('Bearer session-secret-token offline'));
      },
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Connect Etsy' }));
    await user.click(screen.getByRole('button', { name: 'Authorize in browser' }));
    await screen.findByRole('button', { name: 'Open authorization page' });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(await screen.findByText('Connection failed')).toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\] offline/)).toBeInTheDocument();
    expect(screen.queryByText(/session-secret-token/)).not.toBeInTheDocument();
    expect(sessionCalls).toBe(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(sessionCalls).toBe(1);
  });

  it('clears sensitive credential inputs after a credentials wizard completes', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () =>
        Promise.resolve({
          flowId: 'flow-cred',
          platform: 'woocommerce',
          status: 'awaiting_credentials',
          stepType: 'credentials',
          authorizeUrl: '',
          scopes: null,
          fields: WOO_FIELDS,
          options: null,
          connection: null,
          errorCode: '',
          errorMessage: '',
        }),
      continueFlow: () =>
        Promise.resolve({
          flowId: 'flow-cred',
          platform: 'woocommerce',
          status: 'completed',
          stepType: 'completed',
          authorizeUrl: '',
          scopes: null,
          fields: null,
          options: null,
          connection: CONNECTED,
          errorCode: '',
          errorMessage: '',
        }),
    });
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Connect WooCommerce' }));
    await user.type(screen.getByLabelText('Store URL'), 'https://shop.example.com');
    await user.type(screen.getByLabelText('Consumer key'), 'ck_secret');
    await user.type(screen.getByLabelText('Consumer secret'), 'cs_secret');
    await user.selectOptions(screen.getByLabelText('Region'), 'us');
    await user.click(screen.getByRole('button', { name: 'Start connection' }));
    await user.click(await screen.findByRole('button', { name: 'Verify and connect' }));

    expect(
      await screen.findByText('Store connection “Moonlight Studio” completed.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Consumer secret')).not.toBeInTheDocument();
    expect(screen.queryByText(/cs_secret/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Connect WooCommerce' }));
    expect(await screen.findByLabelText('Consumer key')).toHaveValue('');
    expect(screen.getByLabelText('Consumer secret')).toHaveValue('');
  });

  it('updates credentials for a credentials-based connection and refetches', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [ERROR_CONNECTION], total: 1 }),
      credentials: () => Promise.resolve({ ...ERROR_CONNECTION, hasCredentials: true }),
    });
    renderPage();

    await screen.findByText('Ceramic House');
    await user.click(screen.getByRole('button', { name: 'Update credentials for Ceramic House' }));
    expect(await screen.findByText('Update connection credentials')).toBeInTheDocument();
    expect(
      screen.getByText('Leave secret fields blank to keep the existing credentials.'),
    ).toBeInTheDocument();

    await user.type(screen.getByLabelText('Store URL'), 'https://new.example.com');
    await user.click(screen.getByRole('button', { name: 'Save credentials' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'OpsStoresService.UpdateConnectionCredentials',
        { id: 'conn-2', values: { baseUrl: 'https://new.example.com' } },
      ),
    );
    expect(
      await screen.findByText('Credentials for connection “Ceramic House” were updated.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Update connection credentials')).not.toBeInTheDocument();
    await waitFor(() =>
      expect(callsFor('OpsStoresService.ListConnections').length).toBeGreaterThanOrEqual(2),
    );
  });

  it('keeps updated credential inputs and shows a redacted error when saving fails', async () => {
    const user = userEvent.setup();
    setupInvoke({
      connections: () => Promise.resolve({ connections: [ERROR_CONNECTION], total: 1 }),
      credentials: () => Promise.reject(new Error('Bearer super-secret-token rejected')),
    });
    renderPage();

    await screen.findByText('Ceramic House');
    await user.click(screen.getByRole('button', { name: 'Update credentials for Ceramic House' }));
    await screen.findByText('Update connection credentials');
    await user.type(screen.getByLabelText('Store URL'), 'https://keep.example.com');
    await user.type(screen.getByLabelText('Consumer secret'), 'cs_keep');
    await user.click(screen.getByRole('button', { name: 'Save credentials' }));

    expect(await screen.findByText('Bearer [REDACTED] rejected')).toBeInTheDocument();
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.getByText('Update connection credentials')).toBeInTheDocument();
    expect(screen.getByLabelText('Store URL')).toHaveValue('https://keep.example.com');
    expect(screen.getByLabelText('Consumer secret')).toHaveValue('cs_keep');
  });

  it('reports a load error with a retry that recovers', async () => {
    const user = userEvent.setup();
    let attempt = 0;
    setupInvoke({
      connections: () => {
        attempt += 1;
        if (attempt === 1) {
          return Promise.reject(new Error('Bearer secret-token offline'));
        }
        return Promise.resolve({ connections: [CONNECTED], total: 1 });
      },
    });
    renderPage();

    expect(await screen.findByText('Failed to load store connections')).toBeInTheDocument();
    expect(screen.getByText('Bearer [REDACTED] offline')).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
  });

  it('filters connections by platform on the server and supports all platforms', async () => {
    const user = userEvent.setup();
    setupInvoke({
      catalog: () => Promise.resolve([CATALOG[0], AMAZON_PLATFORM]),
      connections: (input) => {
        const platform = (input as { platform?: string }).platform;
        if (platform === 'amazon') {
          return Promise.resolve({ connections: [AMAZON_CONNECTION], total: 1 });
        }
        return Promise.resolve({ connections: [CONNECTED], total: 1 });
      },
    });
    renderPage();

    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    await chooseOption(user, screen.getByRole('combobox', { name: 'Platform' }), 'Amazon');

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
        platform: 'amazon',
        limit: 20,
        offset: 0,
      }),
    );
    expect(await screen.findByText('Amazon Store')).toBeInTheDocument();
    expect(screen.queryByText('Moonlight Studio')).not.toBeInTheDocument();

    await chooseOption(user, screen.getByRole('combobox', { name: 'Platform' }), 'All platforms');
    await waitFor(() => {
      const listCalls = callsFor('OpsStoresService.ListConnections');
      expect(listCalls[listCalls.length - 1]).toEqual([
        'OpsStoresService.ListConnections',
        { limit: 20, offset: 0 },
      ]);
    });
    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
  });

  it('paginates server results with next, previous, and page size changes', async () => {
    const user = userEvent.setup();
    const requests: Array<Record<string, unknown>> = [];
    setupInvoke({
      connections: (input) => {
        const params = input as { limit?: number; offset?: number };
        requests.push(params);
        const page =
          params.offset === 0
            ? [CONNECTED]
            : params.offset === 20
              ? [{ ...CONNECTED, id: 'conn-page-2', shopName: 'Second Page Shop' }]
              : [{ ...CONNECTED, id: 'conn-page-3', shopName: 'Third Page Shop' }];
        return Promise.resolve({ connections: page, total: 45 });
      },
    });
    renderPage();

    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
        limit: 20,
        offset: 20,
      }),
    );
    expect(await screen.findByText('Second Page Shop')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Previous' }));
    await waitFor(() => expect(requests[requests.length - 1]).toEqual({ limit: 20, offset: 0 }));
    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Second Page Shop')).toBeInTheDocument();
    await chooseOption(user, screen.getByRole('combobox', { name: 'Rows per page' }), '50');
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.ListConnections', {
        limit: 50,
        offset: 0,
      }),
    );
    expect(requests[requests.length - 1]).toEqual({ limit: 50, offset: 0 });
    expect(screen.getByText('Page 1')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
  });

  it('falls back one page when deleting the last connection on a later page', async () => {
    const user = userEvent.setup();
    let deleted = false;
    const requests: Array<Record<string, unknown>> = [];
    setupInvoke({
      connections: (input) => {
        const params = input as { limit?: number; offset?: number };
        requests.push(params);
        if (!deleted) {
          return Promise.resolve({
            connections:
              params.offset === 20
                ? [{ ...CONNECTED, id: 'conn-last', shopName: 'Last Page Shop' }]
                : [CONNECTED],
            total: 21,
          });
        }
        if (params.offset === 20) {
          return Promise.resolve({ connections: [], total: 20 });
        }
        return Promise.resolve({ connections: [CONNECTED], total: 20 });
      },
      remove: () => {
        deleted = true;
        return Promise.resolve(true);
      },
    });
    renderPage();

    await screen.findByText('Moonlight Studio');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Last Page Shop')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete Last Page Shop' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete Last Page Shop' }));

    await waitFor(() => expect(requests[requests.length - 1]).toEqual({ limit: 20, offset: 0 }));
    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    expect(screen.getByText('Page 1')).toBeInTheDocument();
  });

  it('derives platform filter options from the catalog instead of the current page', async () => {
    const user = userEvent.setup();
    let pageTwoRequests = 0;
    setupInvoke({
      catalog: () => Promise.resolve(null),
      connections: (input) => {
        const params = input as { offset?: number };
        if (params.offset === 20) {
          pageTwoRequests += 1;
          return Promise.resolve({
            connections: [
              { ...CONNECTED, id: 'conn-page-2', platform: 'amazon', shopName: 'Amazon Shop' },
            ],
            total: 25,
          });
        }
        return Promise.resolve({ connections: [CONNECTED], total: 25 });
      },
    });
    renderPage();

    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox', { name: 'Platform' }));
    expect(await screen.findByRole('option', { name: 'All platforms' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Etsy' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'All platforms' }));

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Amazon Shop')).toBeInTheDocument();
    expect(pageTwoRequests).toBe(1);

    await user.click(screen.getByRole('combobox', { name: 'Platform' }));
    expect(await screen.findByRole('option', { name: 'All platforms' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Amazon' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Etsy' })).not.toBeInTheDocument();
  });

  it('shows catalog display names in the connection platform column', async () => {
    setupInvoke({
      catalog: () => Promise.resolve([CATALOG[0], AMAZON_PLATFORM]),
      connections: () => Promise.resolve({ connections: [CONNECTED, AMAZON_CONNECTION], total: 2 }),
    });
    renderPage();

    const etsyRow = (await screen.findByText('Moonlight Studio')).closest('tr');
    const amazonRow = screen.getByText('Amazon Store').closest('tr');
    if (etsyRow === null || amazonRow === null) {
      throw new Error('connection rows not found');
    }
    expect(within(etsyRow).getByText('Etsy')).toBeInTheDocument();
    expect(within(etsyRow).queryByText('etsy')).not.toBeInTheDocument();
    expect(within(amazonRow).getByText('Amazon')).toBeInTheDocument();
    expect(within(amazonRow).queryByText('amazon')).not.toBeInTheDocument();
  });

  it('does not jump back a page when loading the next page fails', async () => {
    const user = userEvent.setup();
    const requests: Array<Record<string, unknown>> = [];
    let pageTwoAttempts = 0;
    setupInvoke({
      connections: (input) => {
        const params = input as { limit?: number; offset?: number };
        requests.push(params);
        if (params.offset === 20) {
          pageTwoAttempts += 1;
          if (pageTwoAttempts === 1) {
            return Promise.reject(new Error('page two failed'));
          }
          return Promise.resolve({
            connections: [{ ...CONNECTED, id: 'conn-page-2', shopName: 'Second Page Shop' }],
            total: 45,
          });
        }
        return Promise.resolve({ connections: [CONNECTED], total: 45 });
      },
    });
    renderPage();

    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Failed to load store connections')).toBeInTheDocument();
    expect(screen.queryByText('Page 1')).not.toBeInTheDocument();
    expect(requests[requests.length - 1]).toEqual({ limit: 20, offset: 20 });
    expect(requests.filter((request) => request.offset === 0)).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Second Page Shop')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(requests[requests.length - 1]).toEqual({ limit: 20, offset: 20 });
    expect(requests.filter((request) => request.offset === 0)).toHaveLength(1);
  });

  it('does not jump back while refetching a cached empty page', async () => {
    const user = userEvent.setup();
    const requests: Array<Record<string, unknown>> = [];
    let pageTwoCalls = 0;
    let resolveSecond!: (value: unknown) => void;
    setupInvoke({
      connections: (input) => {
        const params = input as { limit?: number; offset?: number };
        requests.push(params);
        if (params.offset === 20) {
          pageTwoCalls += 1;
          if (pageTwoCalls === 1) {
            return Promise.resolve({ connections: [], total: 45 });
          }
          return new Promise((resolve) => {
            resolveSecond = resolve;
          });
        }
        return Promise.resolve({ connections: [CONNECTED], total: 45 });
      },
    });
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 60_000, refetchOnWindowFocus: false },
      },
    });
    render(
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en">
          <StoresPage />
        </I18nProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(requests.filter((request) => request.offset === 0)).toHaveLength(2));
    expect(await screen.findByText('Page 1')).toBeInTheDocument();
    expect(await screen.findByText('Moonlight Studio')).toBeInTheDocument();
    const offsetZeroBefore = requests.filter((request) => request.offset === 0).length;

    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => expect(pageTwoCalls).toBe(2));
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(requests[requests.length - 1]).toEqual({ limit: 20, offset: 20 });
    expect(requests.filter((request) => request.offset === 0)).toHaveLength(offsetZeroBefore);

    await act(async () => {
      resolveSecond({
        connections: [{ ...CONNECTED, id: 'conn-page-2', shopName: 'Second Page Shop' }],
        total: 45,
      });
    });
    expect(await screen.findByText('Second Page Shop')).toBeInTheDocument();
    expect(screen.getByText('Page 2')).toBeInTheDocument();
    expect(requests.filter((request) => request.offset === 0)).toHaveLength(offsetZeroBefore);
  });

  it('connects an Amazon store through multi-field credentials', async () => {
    const user = userEvent.setup();
    setupInvoke({
      catalog: () => Promise.resolve([CATALOG[0], AMAZON_PLATFORM]),
      connections: () => Promise.resolve({ connections: [], total: 0 }),
      start: () => Promise.resolve(undefined),
    });
    renderPage();

    const connectButton = await screen.findByRole('button', { name: 'Connect store' });
    await waitFor(() => expect(connectButton).toBeEnabled());
    await user.click(connectButton);
    expect(await screen.findByText('Connect a store')).toBeInTheDocument();

    const wizardPlatform = screen
      .getAllByLabelText('Platform')
      .find((element) => element.tagName === 'SELECT');
    expect(wizardPlatform).toBeDefined();
    await user.selectOptions(wizardPlatform as HTMLElement, 'amazon');

    expect(await screen.findByLabelText('Seller ID')).toBeInTheDocument();
    for (const label of [
      'Seller ID',
      'Client ID',
      'Client Secret',
      'Refresh Token',
      'Access Key ID',
      'Secret Access Key',
      'Region',
      'Marketplace ID',
    ]) {
      expect(screen.getByLabelText(label)).toBeInTheDocument();
    }
    expect(screen.getByLabelText('Client Secret')).toHaveAttribute('type', 'password');
    expect(screen.getByLabelText('Secret Access Key')).toHaveAttribute('type', 'password');

    await user.type(screen.getByLabelText('Seller ID'), 'A1EXAMPLE123');
    await user.type(screen.getByLabelText('Client ID'), 'amzn-client');
    await user.type(screen.getByLabelText('Client Secret'), 'client-secret');
    await user.type(screen.getByLabelText('Refresh Token'), 'refresh-token');
    await user.type(screen.getByLabelText('Access Key ID'), 'AKIAEXAMPLE');
    await user.type(screen.getByLabelText('Secret Access Key'), 'aws-secret');
    await user.selectOptions(screen.getByLabelText('Region'), 'na');
    await user.type(screen.getByLabelText('Marketplace ID'), 'ATVPDKIKX0DER');
    await user.click(screen.getByRole('button', { name: 'Start connection' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('OpsStoresService.StartConnect', {
        platform: 'amazon',
        authMethod: 'credentials',
        credentials: {
          sellerId: 'A1EXAMPLE123',
          clientId: 'amzn-client',
          clientSecret: 'client-secret',
          refreshToken: 'refresh-token',
          accessKeyId: 'AKIAEXAMPLE',
          secretAccessKey: 'aws-secret',
          region: 'na',
          marketplaceId: 'ATVPDKIKX0DER',
        },
      }),
    );
  });
});
