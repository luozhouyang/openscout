import '@testing-library/jest-dom/vitest';

import type { ResearchTask } from '@product-scout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { CollectionPage } from './page';

const { useIpcQueryMock, useIpcEventMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  useIpcEventMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../hooks/use-ipc-event', () => ({
  useIpcEvent: (...args: unknown[]) => useIpcEventMock(...args),
}));

vi.mock('../../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
}));

const COLLECTION_TASK: ResearchTask = {
  id: 'task-1',
  name: 'ceramic mug',
  status: 'running',
  input: { goal: 'ceramic mug', platforms: ['etsy'], mode: 'search' },
  platforms: ['etsy'],
  progress: 0.4,
  startedAt: '2026-12-13T00:00:00.000Z',
  createdAt: '2026-12-13T00:00:00.000Z',
};

const FAILED_TASK: ResearchTask = {
  id: 'task-3',
  name: 'temu caddy',
  status: 'failed',
  input: { goal: 'garden caddy', platforms: ['temu'], mode: 'search' },
  platforms: ['temu'],
  progress: 0.2,
  startedAt: '2026-12-14T09:00:00.000Z',
  completedAt: '2026-12-14T09:00:01.000Z',
  createdAt: '2026-12-14T09:00:00.000Z',
};

const RESEARCH_TASK: ResearchTask = {
  id: 'task-2',
  name: 'wall art research',
  status: 'pending',
  input: { goal: 'wall art research', platforms: ['etsy'] },
  platforms: ['etsy'],
  progress: 0,
  createdAt: '2026-12-12T00:00:00.000Z',
};

interface Mocks {
  refetch: ReturnType<typeof vi.fn>;
}

function mockQueries(tasks: ResearchTask[] = []): Mocks {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((channel: unknown, input?: unknown) => {
    if (channel === 'extension.getStatus') {
      return {
        data: {
          installed: true,
          connected: true,
          extensionVersion: '1.2.3',
          lastSeenAt: '2026-12-14T08:00:00.000Z',
        },
        isLoading: false,
        error: null,
        refetch,
      };
    }
    if (channel === 'research.list') {
      // Mirror the service: collectionOnly filters before the page is sliced.
      const collectionOnly = (input as { collectionOnly?: boolean } | undefined)?.collectionOnly;
      const rows =
        collectionOnly === true ? tasks.filter((task) => task.input.mode !== undefined) : tasks;
      return { data: rows, isLoading: false, error: null, refetch };
    }
    if (channel === 'social.listCaptures') {
      return {
        data: { runs: [], truncated: false },
        isLoading: false,
        error: null,
        refetch,
      };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
  return { refetch };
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
  it('creates and starts a keyword collection task', async () => {
    const user = userEvent.setup();
    mockQueries();
    invokeIpcMock.mockResolvedValue(COLLECTION_TASK);

    renderPage();

    await user.type(screen.getByLabelText('Keyword'), 'ceramic mug');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledTimes(2);
    });
    expect(invokeIpcMock).toHaveBeenNthCalledWith(1, 'research.create', {
      goal: 'ceramic mug',
      platforms: ['etsy'],
      mode: 'search',
      marketId: 'US',
    });
    expect(invokeIpcMock).toHaveBeenNthCalledWith(2, 'research.start', { id: 'task-1' });
    expect(screen.getByRole('status')).toHaveTextContent('Collection task task-1 started.');
  });

  it('derives the marketplace from a listing link', async () => {
    const user = userEvent.setup();
    mockQueries();
    invokeIpcMock.mockResolvedValue(COLLECTION_TASK);

    renderPage();

    await user.selectOptions(screen.getByLabelText('Collect by'), 'link');
    await user.type(screen.getByLabelText('Listing link'), 'https://www.amazon.de/dp/B0001');

    expect(screen.getByLabelText('Marketplace')).toHaveValue('amazon');
    // The link is authoritative, so the select is informational in link mode.
    expect(screen.getByLabelText('Marketplace')).toBeDisabled();
    expect(screen.getByText('Marketplace detected from the listing link.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledTimes(2);
    });
    expect(invokeIpcMock).toHaveBeenNthCalledWith(1, 'research.create', {
      goal: 'https://www.amazon.de/dp/B0001',
      platforms: ['amazon'],
      mode: 'link',
      url: 'https://www.amazon.de/dp/B0001',
    });
  });

  it('rejects a link that does not belong to a supported marketplace', async () => {
    const user = userEvent.setup();
    mockQueries();

    renderPage();

    await user.selectOptions(screen.getByLabelText('Collect by'), 'link');
    await user.type(screen.getByLabelText('Listing link'), 'https://example.com/listing/1');
    await user.click(screen.getByRole('button', { name: 'Start collection' }));

    expect(
      screen.getByText(
        'Could not tell which marketplace this link belongs to. Check that it is an Etsy, Temu or Amazon link.',
      ),
    ).toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('lists only collection tasks and pauses a running one', async () => {
    const user = userEvent.setup();
    mockQueries([COLLECTION_TASK, RESEARCH_TASK]);
    invokeIpcMock.mockResolvedValue({ ...COLLECTION_TASK, status: 'paused' });

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith('research.list', {
      limit: 50,
      collectionOnly: true,
    });
    expect(screen.getByText('Target: ceramic mug')).toBeInTheDocument();
    expect(screen.queryByText('Target: wall art research')).not.toBeInTheDocument();
    expect(screen.getByText('40% complete')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Pause task-1' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('research.pause', { id: 'task-1' });
    });
  });

  it('retries a failed collection task after the user handled the block', async () => {
    const user = userEvent.setup();
    mockQueries([FAILED_TASK]);
    invokeIpcMock.mockResolvedValue({ ...FAILED_TASK, status: 'running', completedAt: undefined });

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Handled — retry task-3' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('research.retry', { id: 'task-3' });
    });
  });

  it('switches to the social tab without duplicating capture logic', async () => {
    const user = userEvent.setup();
    mockQueries();

    renderPage();

    expect(screen.getByRole('heading', { name: 'Data collection' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Social' }));

    expect(screen.getByRole('heading', { name: 'Start a capture' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start capture' })).toBeInTheDocument();
  });
});
