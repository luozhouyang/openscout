import type {
  IntegrationCacheStats,
  IntegrationCatalog,
  IntegrationConnection,
} from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../src/i18n';
import { IntegrationsPage } from '../../src/routes/integrations';

const { useBindingQueryMock, bindingInvokeMock } = vi.hoisted(() => ({
  useBindingQueryMock: vi.fn(),
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useBindingQueryMock(...args),
}));
vi.mock('../../src/lib/errors', () => ({
  isBindingError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const CATALOG: IntegrationCatalog = {
  providers: [
    {
      id: 'anyapi',
      name: 'AnyAPI',
      vendor: 'AnyAPI',
      description: 'gateway',
      icon: 'anyapi',
      websiteUrl: 'https://getanyapi.com/catalog',
      docsUrl: 'https://getanyapi.com/docs',
      categories: ['social', 'ecommerce'],
      capabilities: [{ id: 'anyapi.social', name: 'Social', categoryId: 'social' }],
      pricing: { model: 'freemium', label: 'Free trial + pay per use', detail: 'detail' },
      auth: {
        type: 'api_key',
        fields: [
          {
            key: 'apiKey',
            label: 'API Key',
            placeholder: 'Enter key',
            hint: 'hint',
            required: true,
            secret: true,
          },
        ],
      },
      status: 'stable',
      catalogVersion: 1,
    },
  ],
  categories: ['social', 'ecommerce'],
  connectedCounts: {},
};
const CONNECTION: IntegrationConnection = {
  id: 'int_1',
  providerId: 'anyapi',
  label: 'Main',
  enabled: true,
  cacheEnabled: true,
  config: {},
  hasApiKey: true,
  lastError: '',
  createdAt: '2026-12-18T00:00:00Z',
  updatedAt: '2026-12-18T00:00:00Z',
};
const STATS: IntegrationCacheStats = { entries: 2, totalBytes: 64, hits: 1, savedUsd: 0.01 };

function mockQueries(
  options: { connections?: IntegrationConnection[]; catalog?: IntegrationCatalog } = {},
) {
  const connectionsRefetch = vi.fn().mockResolvedValue(undefined);
  const catalogRefetch = vi.fn().mockResolvedValue(undefined);
  const statsRefetch = vi.fn().mockResolvedValue(undefined);
  useBindingQueryMock.mockImplementation((key: readonly unknown[]) => {
    if (key[1] === 'catalog')
      return {
        data: options.catalog ?? CATALOG,
        isLoading: false,
        error: null,
        refetch: catalogRefetch,
      };
    if (key[1] === 'connections')
      return {
        data: options.connections ?? [],
        isLoading: false,
        error: null,
        refetch: connectionsRefetch,
      };
    if (key[1] === 'cacheStats')
      return { data: STATS, isLoading: false, error: null, refetch: statsRefetch };
    return { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
  });
  return { catalogRefetch, connectionsRefetch, statsRefetch };
}

function renderPage() {
  return render(
    <I18nProvider initialLocale="en">
      <IntegrationsPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useBindingQueryMock.mockReset();
  bindingInvokeMock.mockReset();
});

describe('IntegrationsPage', () => {
  it('shows installed empty state and switches to catalog', async () => {
    const user = userEvent.setup();
    mockQueries();
    renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'Integrations' })).toBeInTheDocument();
    expect(screen.getByText('No APIs connected yet')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'API catalog' }));
    expect(
      screen.getByText('AnyAPI', { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Free trial + pay per use')).toBeInTheDocument();
  });

  it('searches and filters the catalog', async () => {
    const user = userEvent.setup();
    mockQueries();
    renderPage();
    await user.click(screen.getByRole('tab', { name: 'API catalog' }));
    await user.type(screen.getByLabelText('Search APIs'), 'zzzz');
    expect(screen.getByText('No matching APIs')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Search APIs'));
    expect(screen.getByText('1 APIs')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Free trial' }));
    expect(screen.getByText('1 APIs')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toBeInTheDocument();
  });

  it('creates a connection with API key and tests draft', async () => {
    const user = userEvent.setup();
    const { connectionsRefetch } = mockQueries();
    bindingInvokeMock.mockResolvedValue({ ok: true, latencyMs: 30 });
    renderPage();
    await user.click(screen.getByRole('tab', { name: 'API catalog' }));
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.type(screen.getByLabelText('API key'), 'aa_live_secret');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.TestIntegrationConnection',
        {
          providerId: 'anyapi',
          apiKey: 'aa_live_secret',
        },
      ),
    );
    bindingInvokeMock.mockResolvedValue({ ...CONNECTION, id: 'int_new', label: 'AnyAPI' });
    await user.click(screen.getByRole('button', { name: 'Save connection' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.SaveIntegrationConnection',
        {
          providerId: 'anyapi',
          label: 'AnyAPI',
          apiKey: 'aa_live_secret',
        },
      ),
    );
    expect(connectionsRefetch).toHaveBeenCalled();
  });

  it('renders multi-field credentials for Amazon SP-API and submits them', async () => {
    const user = userEvent.setup();
    const amazonCatalog: IntegrationCatalog = {
      ...CATALOG,
      providers: [
        {
          id: 'amazon_sp',
          name: 'Amazon Selling Partner API',
          vendor: 'Amazon',
          description: 'sp-api',
          icon: 'amazon_sp',
          websiteUrl: 'https://developer-docs.amazon.com/sp-api/',
          docsUrl: 'https://developer-docs.amazon.com/sp-api/docs',
          categories: ['ecommerce'],
          capabilities: [{ id: 'amazon_sp.orders', name: 'Orders', categoryId: 'ecommerce' }],
          pricing: { model: 'free', label: 'Free', detail: 'detail' },
          auth: {
            type: 'credentials',
            fields: [
              {
                key: 'clientId',
                label: 'LWA Client ID',
                placeholder: 'client id',
                hint: '',
                required: true,
                secret: false,
              },
              {
                key: 'clientSecret',
                label: 'LWA Client Secret',
                placeholder: 'client secret',
                hint: '',
                required: true,
                secret: true,
              },
              {
                key: 'region',
                label: 'Region',
                placeholder: 'na',
                hint: '',
                required: false,
                secret: false,
              },
            ],
          },
          status: 'stable',
          catalogVersion: 1,
        },
      ],
    };
    mockQueries({ catalog: amazonCatalog });
    renderPage();
    await user.click(screen.getByRole('tab', { name: 'API catalog' }));
    await user.click(screen.getByRole('button', { name: 'Connect' }));
    await user.click(screen.getByRole('button', { name: 'Save connection' }));
    expect(
      screen.getByText('All required credential fields are required for a new connection.'),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText('LWA Client ID'), 'client-1');
    await user.type(screen.getByLabelText('LWA Client Secret'), 'secret-1');
    await user.type(screen.getByLabelText('Region'), 'eu');
    bindingInvokeMock.mockResolvedValue({ ok: true, latencyMs: 20 });
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.TestIntegrationConnection',
        {
          providerId: 'amazon_sp',
          credentials: { clientId: 'client-1', clientSecret: 'secret-1', region: 'eu' },
        },
      ),
    );
    bindingInvokeMock.mockResolvedValue({
      ...CONNECTION,
      id: 'int_amz',
      providerId: 'amazon_sp',
      label: 'Amazon Selling Partner API',
    });
    await user.click(screen.getByRole('button', { name: 'Save connection' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.SaveIntegrationConnection',
        {
          providerId: 'amazon_sp',
          label: 'Amazon Selling Partner API',
          credentials: { clientId: 'client-1', clientSecret: 'secret-1', region: 'eu' },
        },
      ),
    );
  });
  it('shows cache stats, toggles cache, tests, edits and deletes a connection', async () => {
    const user = userEvent.setup();
    const { connectionsRefetch } = mockQueries({ connections: [CONNECTION] });
    bindingInvokeMock.mockResolvedValue({ ...CONNECTION, cacheEnabled: false });
    renderPage();
    expect(screen.getByText(/Cache 2 entries/)).toBeInTheDocument();
    expect(screen.getByText('API key configured')).toBeInTheDocument();
    await user.click(screen.getByRole('switch', { name: 'Toggle local cache' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.SetIntegrationCacheEnabled',
        { id: 'int_1', enabled: false },
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.getByLabelText('API key')).toHaveAttribute(
      'placeholder',
      'Leave blank to keep the existing API key',
    );
    bindingInvokeMock.mockResolvedValue({ ok: true, latencyMs: 12 });
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.TestIntegrationConnection',
        { connectionId: 'int_1', providerId: 'anyapi' },
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete connection?')).toBeInTheDocument();
    bindingInvokeMock.mockResolvedValue({ deleted: true });
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }));
    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith(
        'IntegrationsService.DeleteIntegrationConnection',
        { id: 'int_1' },
      ),
    );
    expect(connectionsRefetch).toHaveBeenCalled();
  });
});
