import '@testing-library/jest-dom/vitest';

import type { ResearchTask, SocialCaptureRunSummary } from '@product-scout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { CollectionTaskTable } from './task-table';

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

const TASK: ResearchTask = {
  id: 'task-1',
  name: 'ceramic mug',
  status: 'running',
  input: { goal: 'ceramic mug', platforms: ['etsy'], mode: 'search' },
  platforms: ['etsy'],
  progress: 0.4,
  createdAt: '2026-12-13T10:00:00.000Z',
};

const RUN: SocialCaptureRunSummary = {
  id: 'run-1',
  platform: 'tiktok',
  mode: 'task',
  status: 'completed',
  query: '#ceramicmug',
  subject: { type: 'keyword', id: 'ceramic mug' },
  postCount: 12,
  commentCount: 30,
  errorCount: 0,
  warnings: [],
  errors: [],
  createdAt: '2026-12-14T09:00:00.000Z',
};

const ACTIVE_RUN: SocialCaptureRunSummary = { ...RUN, status: 'running' };

interface MockOptions {
  tasks?: { data?: ResearchTask[]; error?: Error | null };
  runs?: { data?: { runs: SocialCaptureRunSummary[]; truncated: boolean }; error?: Error | null };
}

function mockQueries({ tasks = {}, runs = {} }: MockOptions = {}): void {
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    const refetch = vi.fn();
    if (channel === 'research.list') {
      return { data: tasks.data ?? [], isLoading: false, error: tasks.error ?? null, refetch };
    }
    if (channel === 'social.listCaptures') {
      return {
        data: runs.data ?? { runs: [], truncated: false },
        isLoading: false,
        error: runs.error ?? null,
        refetch,
      };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
}

function renderTable(props: { refreshToken?: number; highlightKey?: string } = {}): void {
  render(
    <I18nProvider initialLocale="en">
      <CollectionTaskTable {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('CollectionTaskTable', () => {
  it('renders both kinds in one table with their own actions', () => {
    mockQueries({
      tasks: { data: [TASK] },
      runs: { data: { runs: [ACTIVE_RUN], truncated: false } },
    });

    renderTable();

    expect(screen.getByText('ceramic mug')).toBeInTheDocument();
    expect(screen.getByText('#ceramicmug')).toBeInTheDocument();
    expect(screen.getByText('Posts 12 · Comments 30')).toBeInTheDocument();
    expect(screen.getByText('40%')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause task-1' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel run-1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pause run-1' })).not.toBeInTheDocument();
  });

  it('counts and filters by family', async () => {
    const user = userEvent.setup();
    mockQueries({ tasks: { data: [TASK] }, runs: { data: { runs: [RUN], truncated: false } } });

    renderTable();

    expect(screen.getByRole('button', { name: 'All (2)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Running (1)' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Marketplaces (1)' }));

    expect(screen.getByText('ceramic mug')).toBeInTheDocument();
    expect(screen.queryByText('#ceramicmug')).not.toBeInTheDocument();
  });

  it('keeps the other side when one query fails', () => {
    mockQueries({ tasks: { data: [TASK] }, runs: { error: new Error('social down') } });

    renderTable();

    expect(screen.getByText('ceramic mug')).toBeInTheDocument();
    expect(screen.getByText('Could not load social runs')).toBeInTheDocument();
  });

  it('pauses a marketplace task through the shared action map', async () => {
    const user = userEvent.setup();
    mockQueries({ tasks: { data: [TASK] } });
    invokeIpcMock.mockResolvedValue({ ...TASK, status: 'paused' });

    renderTable();

    await user.click(screen.getByRole('button', { name: 'Pause task-1' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('research.pause', { id: 'task-1' });
    });
  });

  it('cancels a social run with its own channel', async () => {
    const user = userEvent.setup();
    mockQueries({ runs: { data: { runs: [ACTIVE_RUN], truncated: false } } });
    invokeIpcMock.mockResolvedValue({ ...RUN, status: 'cancelled' });

    renderTable();

    await user.click(screen.getByRole('button', { name: 'Cancel run-1' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('social.cancelCapture', { runId: 'run-1' });
    });
  });

  it('shows one empty state when both sides are empty', () => {
    mockQueries();

    renderTable();

    expect(screen.getByText('No collection tasks yet')).toBeInTheDocument();
  });

  it('reports truncation when the merged list was cut', () => {
    mockQueries({ runs: { data: { runs: [RUN], truncated: true } } });

    renderTable();

    expect(screen.getByText('Only the most recent tasks are shown.')).toBeInTheDocument();
  });
});
