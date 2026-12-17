import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiProvider } from '@openscout/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { AiProvidersSettingsPage } from '../../../src/routes/settings/ai-providers';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  isIpcClientError: (value: unknown) =>
    typeof value === 'object' && value !== null && 'code' in value,
}));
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

const OPENAI: AiProvider = {
  id: 'p1',
  name: 'OpenAI',
  kind: 'openai',
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  enabled: true,
  hasApiKey: true,
};

const OLLAMA: AiProvider = {
  id: 'p2',
  name: 'Ollama',
  kind: 'ollama',
  model: 'llama3.2',
  enabled: false,
  hasApiKey: false,
};

function mockQuery(
  data: unknown,
  options: { error?: Error; isLoading?: boolean } = {},
): ReturnType<typeof vi.fn> {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch,
  });
  return refetch;
}

function renderPage(locale: 'zh-CN' | 'en' = 'zh-CN') {
  return render(
    <I18nProvider initialLocale={locale}>
      <AiProvidersSettingsPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
  window.localStorage.clear();
});

describe('AiProvidersSettingsPage', () => {
  it('lists providers with kind, model, base URL, enabled state and key badge', () => {
    mockQuery([{ ...OPENAI, apiKey: 'sk-live-should-never-render' }, OLLAMA]);

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith('ai.listProviders');
    expect(
      screen.getByText('OpenAI', { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Ollama', { selector: '[data-slot="card-title"]' }),
    ).toBeInTheDocument();
    expect(screen.getByText('gpt-4o-mini')).toBeInTheDocument();
    expect(screen.getByText('llama3.2')).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();
    expect(screen.getByText('未配置')).toBeInTheDocument();
    expect(screen.getByText('已禁用')).toBeInTheDocument();
    expect(screen.getByText('https://api.openai.com/v1')).toBeInTheDocument();
    expect(screen.getByText(/提供商默认/)).toBeInTheDocument();
    expect(screen.queryByText(/sk-live-should-never-render/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('sk-live-should-never-render');
  });

  it('renders Chinese by default and English when selected', async () => {
    mockQuery([OPENAI]);

    const zh = renderPage('zh-CN');

    expect(screen.getByRole('heading', { level: 1, name: 'AI 模型提供商' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加提供商' })).toBeInTheDocument();
    expect(screen.getByText('已配置')).toBeInTheDocument();

    zh.unmount();

    renderPage('en');

    expect(screen.getByRole('heading', { level: 1, name: 'AI Providers' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add provider' })).toBeInTheDocument();
    expect(screen.getByText('Configured')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Delete OpenAI' }));

    expect(screen.getByText('Delete provider?')).toBeInTheDocument();
    expect(screen.getByText('Delete "OpenAI"? This cannot be undone.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm delete OpenAI' })).toBeInTheDocument();
  });

  it('shows a loading skeleton while providers load', () => {
    mockQuery(undefined, { isLoading: true });

    renderPage();

    expect(document.querySelector('[data-slot="skeleton"]')).not.toBeNull();
    expect(screen.getByRole('status', { name: '正在加载 AI 提供商…' })).toBeInTheDocument();
    expect(screen.queryByText('尚未配置 AI 提供商')).not.toBeInTheDocument();
  });

  it('shows an empty state when no provider is configured', () => {
    mockQuery([]);

    renderPage();

    expect(screen.getByText('尚未配置 AI 提供商')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加第一个提供商' })).toBeInTheDocument();
  });

  it('shows the list error and retries', async () => {
    const refetch = mockQuery(undefined, {
      error: new Error('Unable to read AI provider settings'),
    });

    renderPage();

    expect(await screen.findByText('AI 提供商不可用')).toBeInTheDocument();
    expect(screen.getByText('Unable to read AI provider settings')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '重试' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('creates a provider, refreshes the list and never renders the key', async () => {
    const refetch = mockQuery([]);
    invokeIpcMock.mockResolvedValue({ ...OPENAI, name: 'My OpenAI' });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '添加提供商' }));
    await userEvent.type(screen.getByLabelText('名称'), 'My OpenAI');
    await userEvent.type(screen.getByLabelText('模型'), 'gpt-4o-mini');
    await userEvent.type(screen.getByLabelText('API 密钥'), 'sk-test-secret');
    await userEvent.click(screen.getByRole('button', { name: '保存提供商' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ai.saveProvider', {
        name: 'My OpenAI',
        kind: 'openai',
        model: 'gpt-4o-mini',
        apiKey: 'sk-test-secret',
        enabled: true,
      }),
    );
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('My OpenAI 已保存。')).toBeInTheDocument();
    expect(screen.queryByLabelText('名称')).not.toBeInTheDocument();
    expect(screen.queryByText(/sk-test-secret/)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('sk-test-secret');
  });

  it('edits a provider and omits a blank key so the stored secret is preserved', async () => {
    mockQuery([OPENAI]);
    invokeIpcMock.mockResolvedValue({ ...OPENAI, model: 'gpt-4o' });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '编辑 OpenAI' }));
    expect(screen.getByText(/留空以保留/)).toBeInTheDocument();
    expect(screen.getByText(/当前基础 URL：/)).toBeInTheDocument();
    expect(screen.getByText(/无法从此表单清除/)).toBeInTheDocument();

    const model = screen.getByLabelText('模型');
    await userEvent.clear(model);
    await userEvent.type(model, 'gpt-4o');
    await userEvent.click(screen.getByRole('button', { name: '保存提供商' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ai.saveProvider', {
        id: 'p1',
        name: 'OpenAI',
        kind: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        model: 'gpt-4o',
        enabled: true,
      }),
    );
    expect(invokeIpcMock.mock.calls[0]?.[1]).not.toHaveProperty('apiKey');
  });

  it('clears a previous connection result after the provider is saved', async () => {
    mockQuery([OPENAI]);
    invokeIpcMock.mockImplementation((channel: unknown) =>
      channel === 'ai.testProvider'
        ? Promise.resolve({ ok: true, latencyMs: 42 })
        : Promise.resolve({ ...OPENAI, model: 'gpt-4o' }),
    );

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '测试 OpenAI 的连接' }));
    expect(await screen.findByText('已连接（42 毫秒）')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '编辑 OpenAI' }));
    const model = screen.getByLabelText('模型');
    await userEvent.clear(model);
    await userEvent.type(model, 'gpt-4o');
    await userEvent.click(screen.getByRole('button', { name: '保存提供商' }));

    expect(await screen.findByText('OpenAI 已保存。')).toBeInTheDocument();
    expect(screen.queryByText('已连接（42 毫秒）')).not.toBeInTheDocument();
  });

  it('ignores a test result that arrives after the provider was saved', async () => {
    mockQuery([OPENAI]);
    let resolveTest: (result: unknown) => void = () => undefined;
    const pendingTest = new Promise<unknown>((resolve) => {
      resolveTest = resolve;
    });
    invokeIpcMock.mockImplementation((channel: unknown) =>
      channel === 'ai.testProvider' ? pendingTest : Promise.resolve({ ...OPENAI, model: 'gpt-4o' }),
    );

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '测试 OpenAI 的连接' }));
    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ai.testProvider', { providerId: 'p1' }),
    );

    await userEvent.click(screen.getByRole('button', { name: '编辑 OpenAI' }));
    const model = screen.getByLabelText('模型');
    await userEvent.clear(model);
    await userEvent.type(model, 'gpt-4o');
    await userEvent.click(screen.getByRole('button', { name: '保存提供商' }));
    expect(await screen.findByText('OpenAI 已保存。')).toBeInTheDocument();

    await act(async () => {
      resolveTest({ ok: true, latencyMs: 42 });
      await pendingTest;
    });

    expect(screen.queryByText('已连接（42 毫秒）')).not.toBeInTheDocument();
  });

  it('keeps the form open and usable when saving fails', async () => {
    mockQuery([OPENAI]);
    invokeIpcMock.mockRejectedValue({
      code: 'INVALID_INPUT',
      message: 'Invalid AI provider settings',
    });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '编辑 OpenAI' }));
    await userEvent.click(screen.getByRole('button', { name: '保存提供商' }));

    expect(await screen.findByText('Invalid AI provider settings')).toBeInTheDocument();
    expect(screen.getByText('无法保存提供商')).toBeInTheDocument();
    expect(screen.getByLabelText('名称')).toHaveValue('OpenAI');
    expect(screen.queryByText('OpenAI 已保存。')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '保存提供商' })).toBeEnabled();
  });

  it('tests a saved provider and reports latency', async () => {
    mockQuery([OPENAI]);
    invokeIpcMock.mockResolvedValue({ ok: true, latencyMs: 42 });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '测试 OpenAI 的连接' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ai.testProvider', { providerId: 'p1' }),
    );
    expect(await screen.findByText('已连接（42 毫秒）')).toBeInTheDocument();
  });

  it('renders a redacted connection error', async () => {
    mockQuery([OPENAI]);
    invokeIpcMock.mockResolvedValue({
      ok: false,
      latencyMs: 7,
      error: 'Unauthorized for sk-live-abcdef123',
    });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '测试 OpenAI 的连接' }));

    expect(await screen.findByText('连接失败')).toBeInTheDocument();
    expect(screen.getByText('Unauthorized for sk-***')).toBeInTheDocument();
    expect(screen.queryByText(/sk-live-abcdef123/)).not.toBeInTheDocument();
  });

  it('asks for confirmation before deleting and does nothing until confirmed', async () => {
    mockQuery([OPENAI]);

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 OpenAI' }));

    expect(screen.getByText('删除提供商？')).toBeInTheDocument();
    expect(screen.getByText('删除“OpenAI”？此操作无法撤销。')).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('cancels a pending delete without calling IPC', async () => {
    mockQuery([OPENAI]);

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 OpenAI' }));
    await userEvent.click(screen.getByRole('button', { name: '取消删除 OpenAI' }));

    expect(screen.queryByText('删除提供商？')).not.toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('deletes a confirmed provider, refetches and reports success', async () => {
    const refetch = mockQuery([OPENAI]);
    invokeIpcMock.mockResolvedValue({ deleted: true });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 OpenAI' }));
    expect(invokeIpcMock).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '确认删除 OpenAI' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ai.deleteProvider', { providerId: 'p1' }),
    );
    expect(await screen.findByText('OpenAI 已删除。')).toBeInTheDocument();
    expect(screen.getByText('提供商已删除')).toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('删除提供商？')).not.toBeInTheDocument();
  });

  it('reports an already-deleted provider without claiming success', async () => {
    const refetch = mockQuery([OPENAI]);
    invokeIpcMock.mockResolvedValue({ deleted: false });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 OpenAI' }));
    await userEvent.click(screen.getByRole('button', { name: '确认删除 OpenAI' }));

    await waitFor(() =>
      expect(invokeIpcMock).toHaveBeenCalledWith('ai.deleteProvider', { providerId: 'p1' }),
    );
    expect(await screen.findByText('OpenAI 已被删除或不存在。')).toBeInTheDocument();
    expect(screen.getByText('提供商已不存在')).toBeInTheDocument();
    expect(screen.queryByText('OpenAI 已删除。')).not.toBeInTheDocument();
    expect(screen.queryByText('提供商已删除')).not.toBeInTheDocument();
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('删除提供商？')).not.toBeInTheDocument();
  });

  it('disables the confirmation while a delete is pending', async () => {
    mockQuery([OPENAI]);
    let resolveDelete: (result: unknown) => void = () => undefined;
    const pendingDelete = new Promise<unknown>((resolve) => {
      resolveDelete = resolve;
    });
    invokeIpcMock.mockImplementation(() => pendingDelete);

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 OpenAI' }));
    await userEvent.click(screen.getByRole('button', { name: '确认删除 OpenAI' }));

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '确认删除 OpenAI' })).toBeDisabled(),
    );
    expect(screen.getByText('正在删除…')).toBeInTheDocument();

    await act(async () => {
      resolveDelete({ deleted: true });
      await pendingDelete;
    });
  });

  it('reports a delete failure and keeps the confirmation open', async () => {
    const refetch = mockQuery([OPENAI]);
    invokeIpcMock.mockRejectedValue({
      code: 'DELETE_FAILED',
      message: 'Provider is in use',
    });

    renderPage();

    await userEvent.click(screen.getByRole('button', { name: '删除 OpenAI' }));
    await userEvent.click(screen.getByRole('button', { name: '确认删除 OpenAI' }));

    expect(await screen.findByText('Provider is in use')).toBeInTheDocument();
    expect(screen.getByText('无法删除提供商')).toBeInTheDocument();
    expect(refetch).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '确认删除 OpenAI' })).toBeEnabled();
  });

  it('renders data-sharing controls as disabled without faking persistence', () => {
    mockQuery([OPENAI]);

    renderPage();

    expect(screen.getByText(/尚不可用/)).toBeInTheDocument();
    expect(screen.getByLabelText('共享匿名使用指标')).toBeDisabled();
    expect(screen.getByLabelText('与维护者共享提供商诊断信息')).toBeDisabled();
  });
});
