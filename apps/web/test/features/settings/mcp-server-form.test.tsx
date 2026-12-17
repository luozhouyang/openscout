import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { McpServerSummary } from '@openscout/contracts';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { McpImportDialog, McpServerForm } from '../../../src/features/settings/mcp-server-form';

vi.mock('../../../src/lib/ipc', async () => {
  const actual =
    await vi.importActual<typeof import('../../../src/lib/ipc')>('../../../src/lib/ipc');
  return {
    ...actual,
    invokeIpc: vi.fn(),
  };
});
vi.mock('../../../src/lib/api-client', async () => {
  const ipc = await import('../../../src/lib/ipc');
  const invoke = (ipc as { invokeIpc?: (channel: string, ...args: unknown[]) => unknown })
    .invokeIpc;
  const createProxy = (path: string[] = []): unknown =>
    new Proxy(() => undefined, {
      get(_target, property) {
        if (typeof property !== 'string' || property === 'then') return undefined;
        return createProxy([...path, property]);
      },
      apply(_target, _thisArg, args: unknown[]) {
        return invoke?.(path.join('.'), ...args);
      },
    });
  return { apiClient: createProxy() };
});

const ipcModule = await import('../../../src/lib/ipc');
const invokeIpc = (ipcModule as unknown as { invokeIpc: ReturnType<typeof vi.fn> }).invokeIpc;

const SERVER: McpServerSummary = {
  id: 'seller-sprite',
  name: 'SellerSprite',
  enabled: true,
  transport: 'http',
  url: 'https://mcp.example.com/http',
  headers: { 'X-Client': 'desktop' },
  secretHeaders: ['secret-key'],
  toolAllowlist: [],
  toolDenylist: [],
  toolPolicies: {},
  approvalMode: 'manual',
  maxExposedTools: 20,
  connectTimeoutMs: 5000,
  toolTimeoutMs: 30000,
  maxCallsPerRun: 10,
  requestsPerMinute: 40,
  hasSecret: { 'secret-key': true },
  toolCount: 3,
  exposedCount: 3,
  status: 'connected',
};

function renderForm(ui: ReactElement, locale: 'zh-CN' | 'en' = 'en') {
  return render(<I18nProvider initialLocale={locale}>{ui}</I18nProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(invokeIpc).mockResolvedValue(SERVER);
  window.localStorage.clear();
});

describe('McpServerForm', () => {
  it('creates a server without sending a secret when the secret field is empty', async () => {
    renderForm(<McpServerForm open onOpenChange={vi.fn()} onSaved={vi.fn()} />);

    await userEvent.type(screen.getByLabelText('Name'), 'SellerSprite');
    await userEvent.type(screen.getByLabelText('Endpoint URL'), 'https://mcp.example.com/http');
    await userEvent.click(screen.getByRole('button', { name: 'Add secret header' }));

    const secretValue = screen.getByLabelText(/^Secret value 1$/);
    expect(secretValue).toHaveAttribute('type', 'password');
    expect(secretValue).toHaveValue('');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(invokeIpc).toHaveBeenCalledWith('mcp.saveServer', expect.anything()),
    );
    const payload = vi.mocked(invokeIpc).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(payload).toMatchObject({ name: 'SellerSprite', url: 'https://mcp.example.com/http' });
    expect(payload).not.toHaveProperty('secrets');
  });

  it('shows a stored placeholder for an existing secret and does not resend it untouched', async () => {
    renderForm(<McpServerForm server={SERVER} open onOpenChange={vi.fn()} onSaved={vi.fn()} />);

    expect(screen.getByText('Stored')).toBeInTheDocument();
    expect(screen.getByText(/Edit SellerSprite/)).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('past-secret-value');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(invokeIpc).toHaveBeenCalledWith('mcp.saveServer', expect.anything()),
    );
    const payload = vi.mocked(invokeIpc).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(payload).toMatchObject({ id: 'seller-sprite' });
    expect(payload).not.toHaveProperty('secrets');
  });

  it('sends a typed secret header value on submit', async () => {
    renderForm(<McpServerForm server={SERVER} open onOpenChange={vi.fn()} onSaved={vi.fn()} />);

    await userEvent.type(screen.getByLabelText(/^Secret value 1$/), 'fresh-value');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(invokeIpc).toHaveBeenCalledWith('mcp.saveServer', expect.anything()),
    );
    const payload = vi.mocked(invokeIpc).mock.calls[0]?.[1] as Record<string, unknown>;
    expect(payload).toMatchObject({ secrets: { 'secret-key': 'fresh-value' } });
  });

  it('warns about automatic execution and requires https', async () => {
    renderForm(<McpServerForm open onOpenChange={vi.fn()} onSaved={vi.fn()} />);

    await userEvent.type(screen.getByLabelText('Name'), 'SellerSprite');
    await userEvent.type(screen.getByLabelText('Endpoint URL'), 'http://insecure.example.com');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText(/must be a valid https URL/)).toBeInTheDocument();
    expect(invokeIpc).not.toHaveBeenCalled();
  });
});

describe('McpImportDialog', () => {
  it('passes the raw document to importServers and warns about missing secrets', async () => {
    const onImported = vi.fn();
    vi.mocked(invokeIpc).mockResolvedValue({
      imported: ['seller-sprite'],
      skipped: [{ id: 'stdio-one', reason: 'stdio servers are not supported' }],
      needsSecret: [{ serverId: 'seller-sprite', header: 'X-Api-Key' }],
    });

    renderForm(<McpImportDialog open onOpenChange={vi.fn()} onImported={onImported} />);

    const document =
      '{"mcpServers":{"seller-sprite":{"type":"http","url":"https://mcp.example.com/http"}}}';
    fireEvent.change(screen.getByLabelText('Import content (JSON)'), {
      target: { value: document },
    });
    await userEvent.click(screen.getByRole('button', { name: 'Import servers' }));

    await waitFor(() => expect(invokeIpc).toHaveBeenCalledWith('mcp.importServers', { document }));
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/seller-sprite \/ X-Api-Key/)).toBeInTheDocument();
    expect(screen.getByText('Import finished')).toBeInTheDocument();
    expect(screen.getByText(/stdio servers are not supported/)).toBeInTheDocument();
  });
});
