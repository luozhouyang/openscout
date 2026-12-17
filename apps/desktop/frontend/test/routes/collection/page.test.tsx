import '@testing-library/jest-dom/vitest';

import type { ExtensionStatus, ResearchTask } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { CollectionPage } from '../../../src/routes/collection/page';

const { useIpcQueryMock, useIpcEventMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  useIpcEventMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/hooks/use-ipc-event', () => ({
  useIpcEvent: (...args: unknown[]) => useIpcEventMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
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

const TASK: ResearchTask = {
  id: 'task-1',
  name: 'ceramic mug',
  status: 'running',
  input: { goal: 'ceramic mug', platforms: ['etsy'], mode: 'search' },
  platforms: ['etsy'],
  progress: 0.4,
  createdAt: '2026-12-13T00:00:00.000Z',
};

function mockQueries(status: ExtensionStatus, tasks: ResearchTask[] = []): void {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel === 'extension.getStatus') {
      return { data: status, isLoading: false, error: null, refetch };
    }
    if (channel === 'research.list') {
      return { data: tasks, isLoading: false, error: null, refetch };
    }
    if (channel === 'social.listCaptures') {
      return { data: { runs: [], truncated: false }, isLoading: false, error: null, refetch };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
}

function renderPage(locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <CollectionPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('CollectionPage', () => {
  it('shows both source families at once without tabs', () => {
    mockQueries({ installed: true, connected: true });

    renderPage();

    expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'TikTok' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Instagram' })).toBeInTheDocument();
  });

  it('starts a marketplace task and reveals it in the table', async () => {
    const user = userEvent.setup();
    mockQueries({ installed: true, connected: true }, [TASK]);
    invokeIpcMock.mockResolvedValue(TASK);

    renderPage();

    await user.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenNthCalledWith(1, 'research.create', {
        goal: 'ceramic mug',
        platforms: ['etsy'],
        mode: 'search',
        marketId: 'US',
      });
      expect(invokeIpcMock).toHaveBeenNthCalledWith(2, 'research.start', { id: 'task-1' });
    });
    expect(await screen.findByText('40%')).toBeInTheDocument();
  });

  it('hides the extension banner while connected', () => {
    mockQueries({ installed: true, connected: true });

    renderPage();

    expect(screen.queryByText(/paired but disconnected/)).not.toBeInTheDocument();
  });

  it('warns when the extension is disconnected', () => {
    mockQueries({ installed: true, connected: false, auth: 'paired' });

    renderPage();

    expect(screen.getByRole('status')).toHaveTextContent('paired but disconnected');
  });

  it('scrolls to the new row when the confirmation link is clicked', async () => {
    const user = userEvent.setup();
    mockQueries({ installed: true, connected: true });
    invokeIpcMock.mockResolvedValue(TASK);
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    renderPage();

    await user.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));
    await user.click(await screen.findByRole('button', { name: 'View task' }));

    expect(scrollIntoView).toHaveBeenCalled();
  });
});
