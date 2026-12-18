import '@testing-library/jest-dom/vitest';

import type { ExtensionStatus, ListingsListResult, ResearchTask } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { CollectionPage } from '../../../src/routes/collection/page';

const { useIpcQueryMock, useIpcEventMock, invokeBindingMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  useIpcEventMock: vi.fn(),
  invokeBindingMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/hooks/use-wails-event', () => ({
  useWailsEvent: (...args: unknown[]) => useIpcEventMock(...args),
  subscribeWailsEvent: vi.fn(() => vi.fn()),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock((path: string, ...args: unknown[]) => invokeBindingMock(path, ...args));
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

const LISTING = {
  id: 'listing-1',
  platform: 'etsy',
  externalId: '8123456001',
  url: 'https://www.etsy.com/listing/8123456001',
  title: 'Linen wall art print',
  price: 24.5,
  currency: 'USD',
  imageUrls: [],
  attributes: {},
  firstSeenAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-09T00:00:00.000Z',
};

function mockQueries(status: ExtensionStatus, tasks: ResearchTask[] = []): void {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((queryKey: unknown) => {
    const key = queryKey as unknown[];
    const channel = `${String(key[0])}.${String(key[1])}`;
    if (channel === 'extension.getStatus') {
      return { data: status, isLoading: false, error: null, refetch };
    }
    if (channel === 'research.list') {
      return { data: tasks, isLoading: false, error: null, refetch };
    }
    if (channel === 'social.listCaptures') {
      return { data: { runs: [], truncated: false }, isLoading: false, error: null, refetch };
    }
    if (channel === 'listings.platforms') {
      return {
        data: [{ id: 'etsy', displayName: 'Etsy', count: 1 }],
        isLoading: false,
        error: null,
        refetch,
      };
    }
    if (channel === 'listings.list') {
      return {
        data: { items: [LISTING], total: 1 } satisfies ListingsListResult,
        isLoading: false,
        error: null,
        refetch,
      };
    }
    throw new Error(`unexpected channel: ${channel}`);
  });
}

function renderPage(
  props: { initialTab?: 'tasks' | 'results' } = {},
  locale: 'zh-CN' | 'en' = 'en',
): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <CollectionPage {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeBindingMock.mockReset();
});

describe('CollectionPage', () => {
  it('shows tasks and results tabs and opens the composer dialog from the header', async () => {
    const user = userEvent.setup();
    mockQueries({ installed: true, connected: true });

    renderPage();

    expect(screen.getByRole('tab', { name: 'Collection tasks' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Collected results' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'New collection' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Etsy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'TikTok' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Instagram' })).toBeInTheDocument();
  });

  it('starts a marketplace task in the dialog and reveals it in the task table', async () => {
    const user = userEvent.setup();
    mockQueries({ installed: true, connected: true }, [TASK]);
    invokeBindingMock.mockResolvedValue(TASK);

    renderPage();
    await user.click(screen.getByRole('button', { name: 'New collection' }));
    await user.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenNthCalledWith(1, 'ResearchService.Create', {
        goal: 'ceramic mug',
        platforms: ['etsy'],
        mode: 'search',
        marketId: 'US',
      });
      expect(invokeBindingMock).toHaveBeenNthCalledWith(2, 'ResearchService.Start', {
        id: 'task-1',
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
    expect(await screen.findByText('40%')).toBeInTheDocument();
  });

  it('shows collected listings on the results tab', async () => {
    const user = userEvent.setup();
    mockQueries({ installed: true, connected: true });

    renderPage();

    await user.click(screen.getByRole('tab', { name: 'Collected results' }));
    expect(await screen.findByRole('button', { name: 'Linen wall art print' })).toBeInTheDocument();
    expect(screen.getByText('USD 24.50')).toBeInTheDocument();
  });

  it('opens directly on the results tab for the legacy listings route', async () => {
    mockQueries({ installed: true, connected: true });

    renderPage({ initialTab: 'results' });

    expect(await screen.findByRole('button', { name: 'Linen wall art print' })).toBeInTheDocument();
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
});
