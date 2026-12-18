import '@testing-library/jest-dom/vitest';

import type {
  ResearchTask,
  ResearchTaskDetail,
  SocialCaptureRunSummary,
} from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { CollectionTaskTable } from '../../../src/features/collection/task-table';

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
  detail?: ResearchTaskDetail;
}

function mockQueries({ tasks = {}, runs = {}, detail }: MockOptions = {}): void {
  useIpcQueryMock.mockImplementation((queryKey: unknown) => {
    const key = queryKey as unknown[];
    const channel = `${String(key[0])}.${String(key[1])}`;
    const input = key[2];
    const refetch = vi.fn().mockResolvedValue(undefined);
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
    if (channel === 'research.get') {
      return {
        data: detail ?? { ...TASK, ...(input as { id: string }) },
        isLoading: false,
        error: null,
        refetch,
      };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
}

function renderTable(
  props: { refreshToken?: number; highlightKey?: string } = {},
  locale: 'zh-CN' | 'en' = 'en',
): void {
  render(
    <I18nProvider initialLocale={locale}>
      <CollectionTaskTable {...props} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeBindingMock.mockReset();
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

  it('uses compact icon actions with accessible names and tooltips', () => {
    mockQueries({
      tasks: { data: [TASK] },
      runs: { data: { runs: [ACTIVE_RUN], truncated: false } },
    });

    renderTable();

    expect(screen.getByRole('button', { name: 'Details task-1' })).toHaveAttribute(
      'title',
      'Details',
    );
    expect(screen.getByRole('button', { name: 'Pause task-1' })).toHaveAttribute('title', 'Pause');
    expect(screen.getByRole('button', { name: 'Cancel task-1' })).toHaveAttribute(
      'title',
      'Cancel',
    );
    expect(screen.getByRole('button', { name: 'Cancel run-1' })).toHaveAttribute('title', 'Cancel');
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
    invokeBindingMock.mockResolvedValue({ ...TASK, status: 'paused' });

    renderTable();

    await user.click(screen.getByRole('button', { name: 'Pause task-1' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('ResearchService.Pause', { id: 'task-1' });
    });
  });

  it('cancels a social run with its own channel', async () => {
    const user = userEvent.setup();
    mockQueries({ runs: { data: { runs: [ACTIVE_RUN], truncated: false } } });
    invokeBindingMock.mockResolvedValue({ ...RUN, status: 'cancelled' });

    renderTable();

    await user.click(screen.getByRole('button', { name: 'Cancel run-1' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('SocialService.CancelCapture', {
        runId: 'run-1',
      });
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

  it('shows the failure summary and attention badge on a marketplace row', () => {
    const blocked: ResearchTask = {
      ...TASK,
      id: 'task-2',
      status: 'blocked',
      lastFailure: {
        code: 'CAPTCHA',
        kind: 'needs_user',
        message: 'Solve captcha Bearer secret-token',
        stage: 'extract',
        retryable: false,
        attempt: 2,
      },
      lastStage: 'extract',
      attemptCount: 2,
    };
    mockQueries({ tasks: { data: [blocked] } });

    renderTable();

    expect(screen.getByText('CAPTCHA')).toBeInTheDocument();
    expect(screen.getByText(/Solve captcha Bearer \[REDACTED\]/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('1 alerts')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Handled — continue task-2' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel task-2' })).toBeInTheDocument();
    expect(screen.queryByText('Handled — retry')).not.toBeInTheDocument();
  });

  it('uses retry-now, rerun and continue actions with the right IPC modes', async () => {
    const user = userEvent.setup();
    const scheduled: ResearchTask = {
      ...TASK,
      id: 'task-3',
      status: 'retry_scheduled',
      nextAttemptAt: '2026-12-13T10:10:00.000Z',
    };
    const failed: ResearchTask = {
      ...TASK,
      id: 'task-4',
      status: 'failed',
      lastFailure: {
        code: 'EXTRACTION_FAILED',
        kind: 'permanent',
        message: 'Extraction failed',
        stage: 'extract',
        retryable: false,
        attempt: 2,
      },
    };
    const blocked: ResearchTask = {
      ...TASK,
      id: 'task-5',
      status: 'blocked',
    };
    mockQueries({ tasks: { data: [scheduled, failed, blocked] } });
    invokeBindingMock.mockResolvedValue(TASK);

    renderTable();

    expect(screen.getByText(/Next retry/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry now task-3' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel task-3' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rerun from start task-4' }));
    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenLastCalledWith('ResearchService.Retry', {
        id: 'task-4',
        mode: 'rerun',
      });
    });

    await user.click(screen.getByRole('button', { name: 'Handled — continue task-5' }));
    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenLastCalledWith('ResearchService.Retry', {
        id: 'task-5',
        mode: 'resume',
      });
    });

    await user.click(screen.getByRole('button', { name: 'Retry now task-3' }));
    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenLastCalledWith('ResearchService.Retry', {
        id: 'task-3',
        mode: 'resume',
      });
    });
  });

  it('localizes the new action labels and no longer shows the misleading retry label', () => {
    const failed: ResearchTask = { ...TASK, id: 'task-6', status: 'failed' };
    mockQueries({ tasks: { data: [failed] } });

    renderTable({}, 'zh-CN');

    expect(screen.getByRole('button', { name: '立即重试 task-6' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '从头重跑 task-6' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '取消 task-6' })).toBeInTheDocument();
    expect(screen.queryByText('已处理，重试')).not.toBeInTheDocument();
  });

  it('selects mixed rows and bulk deletes them through both channels', async () => {
    const user = userEvent.setup();
    mockQueries({ tasks: { data: [TASK] }, runs: { data: { runs: [RUN], truncated: false } } });
    invokeBindingMock.mockImplementation((path: string) => {
      if (path === 'ResearchService.DeleteTasks') return Promise.resolve({ deleted: 1 });
      if (path === 'SocialService.DeleteCaptures') return Promise.resolve({ deleted: 1 });
      return Promise.resolve({});
    });

    renderTable();

    expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: `Select ${TASK.input.goal}` }));
    expect(screen.getByRole('toolbar', { name: 'Bulk actions' })).toBeInTheDocument();
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Select #ceramicmug' }));
    expect(screen.getByText('2 selected')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByText(/Captured data is kept/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(invokeBindingMock).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('ResearchService.DeleteTasks', {
        ids: ['task-1'],
      });
      expect(invokeBindingMock).toHaveBeenCalledWith('SocialService.DeleteCaptures', {
        ids: ['run-1'],
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).not.toBeInTheDocument();
    });
  });

  it('toggles all visible rows from the header checkbox', async () => {
    const user = userEvent.setup();
    mockQueries({ tasks: { data: [TASK] }, runs: { data: { runs: [RUN], truncated: false } } });

    renderTable();

    const selectAll = screen.getByRole('checkbox', { name: 'Select all collection tasks' });
    await user.click(selectAll);
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    await user.click(selectAll);
    expect(screen.queryByRole('toolbar', { name: 'Bulk actions' })).not.toBeInTheDocument();
  });

  it('shows a localized delete error and keeps the selection when bulk delete fails', async () => {
    const user = userEvent.setup();
    mockQueries({ tasks: { data: [TASK] } });
    invokeBindingMock.mockRejectedValue(new Error('delete failed'));

    renderTable({}, 'zh-CN');

    await user.click(screen.getByRole('checkbox', { name: `选择 ${TASK.input.goal}` }));
    await user.click(screen.getByRole('button', { name: '删除所选' }));
    expect(screen.getByRole('heading', { name: '删除采集任务？' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '删除' }));

    expect(await screen.findByText('无法删除采集任务')).toBeInTheDocument();
    expect(screen.getByText('delete failed')).toBeInTheDocument();
    expect(screen.getByText('已选 1 条')).toBeInTheDocument();
  });

  it('opens the task detail drawer from a marketplace row', async () => {
    const user = userEvent.setup();
    mockQueries({
      tasks: { data: [TASK] },
      detail: { ...TASK, steps: [], events: [] },
    });

    renderTable();

    await user.click(screen.getByRole('button', { name: 'Details task-1' }));

    expect(await screen.findByRole('heading', { name: 'Task details' })).toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['research', 'get', { id: 'task-1' }],
      expect.any(Function),
    );
  });
});
