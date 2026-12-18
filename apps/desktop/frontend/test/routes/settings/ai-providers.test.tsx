import type { AiProvider } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { AiProvidersSettingsPage } from '../../../src/routes/settings/ai-providers';

const { useIpcQueryMock, bindingInvokeMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  bindingInvokeMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));
vi.mock('../../../src/lib/errors', () => ({
  isBindingError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => bindingInvokeMock(path, ...args));
});

const PROVIDER: AiProvider = {
  id: 'p1',
  name: 'OpenAI',
  kind: 'openai',
  model: 'gpt-test',
  enabled: true,
  hasApiKey: true,
};

function mockProviders(data: AiProvider[]) {
  const refetch = vi.fn().mockResolvedValue({ data });
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: false,
    error: null,
    refetch,
  });
  return refetch;
}

function renderPage(locale: 'zh-CN' | 'en' = 'en') {
  return render(
    <I18nProvider initialLocale={locale}>
      <AiProvidersSettingsPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  bindingInvokeMock.mockReset();
});

describe('AiProvidersSettingsPage', () => {
  it('lists providers with kind, model and key status', () => {
    mockProviders([PROVIDER]);
    renderPage();
    expect(useIpcQueryMock).toHaveBeenCalledWith(['aiProviders', 'list'], expect.any(Function));
    expect(
      screen.getByText('OpenAI', { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(screen.getByText('gpt-test')).toBeInTheDocument();
    expect(screen.getByText('API key configured')).toBeInTheDocument();
    expect(screen.getByText('Enabled')).toBeInTheDocument();
  });

  it('creates a provider and refreshes the list', async () => {
    const user = userEvent.setup();
    const refetch = mockProviders([]);
    bindingInvokeMock.mockResolvedValue({
      ...PROVIDER,
      name: 'My AI',
      model: 'gpt-test',
      hasApiKey: true,
    });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Add first provider' }));
    await user.type(screen.getByLabelText('Name'), 'My AI');
    await user.type(screen.getByLabelText('Model'), 'gpt-test');
    await user.type(screen.getByLabelText('API key'), 'secret-key');
    await user.click(screen.getByRole('button', { name: 'Save AI provider' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('AIProviderService.SaveProvider', {
        name: 'My AI',
        kind: 'openai',
        model: 'gpt-test',
        apiKey: 'secret-key',
        enabled: true,
      }),
    );
    expect(refetch).toHaveBeenCalled();
    expect(await screen.findByText('My AI saved.')).toBeInTheDocument();
  });

  it('tests a provider connection and displays the result', async () => {
    const user = userEvent.setup();
    mockProviders([PROVIDER]);
    bindingInvokeMock.mockResolvedValue({ ok: true, latencyMs: 42 });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Test OpenAI' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('AIProviderService.TestProvider', {
        providerId: 'p1',
      }),
    );
    expect(await screen.findByText('Connection succeeded (42 ms)')).toBeInTheDocument();
  });

  it('confirms and deletes a provider', async () => {
    const user = userEvent.setup();
    const refetch = mockProviders([PROVIDER]);
    bindingInvokeMock.mockResolvedValue(undefined);
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Delete OpenAI' }));
    expect(screen.getByText('Delete AI provider?')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('AIProviderService.DeleteProvider', {
        providerId: 'p1',
      }),
    );
    expect(refetch).toHaveBeenCalled();
    expect(await screen.findByText('OpenAI deleted.')).toBeInTheDocument();
  });

  it('edits a provider without requiring a new API key', async () => {
    const user = userEvent.setup();
    mockProviders([PROVIDER]);
    bindingInvokeMock.mockResolvedValue({ ...PROVIDER, name: 'Renamed' });
    renderPage();

    await user.click(screen.getByRole('button', { name: 'Edit OpenAI' }));
    const nameInput = screen.getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Renamed');
    await user.click(screen.getByRole('button', { name: 'Save AI provider' }));

    await waitFor(() =>
      expect(bindingInvokeMock).toHaveBeenCalledWith('AIProviderService.SaveProvider', {
        id: 'p1',
        name: 'Renamed',
        kind: 'openai',
        model: 'gpt-test',
        enabled: true,
      }),
    );
  });
});
