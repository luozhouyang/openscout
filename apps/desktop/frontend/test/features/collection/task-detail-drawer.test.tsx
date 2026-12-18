import '@testing-library/jest-dom/vitest';

import type { ResearchTaskDetail } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { TaskDetailDrawer } from '../../../src/features/collection/task-detail-drawer';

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

const FAILURE = {
  code: 'CAPTCHA',
  kind: 'needs_user' as const,
  message: 'Solve captcha Bearer super-secret-token to continue',
  stage: 'extract',
  retryable: false,
  attempt: 2,
  pageIndex: 1,
  platform: 'etsy',
  context: { url: 'https://www.etsy.com/search?q=ceramic+mug' },
};

const DETAIL: ResearchTaskDetail = {
  id: 'task-1',
  name: 'ceramic mug',
  status: 'blocked',
  input: { goal: 'ceramic mug', platforms: ['etsy'], mode: 'search' },
  platforms: ['etsy'],
  progress: 0.4,
  createdAt: '2026-12-13T10:00:00.000Z',
  startedAt: '2026-12-13T10:01:00.000Z',
  lastFailure: FAILURE,
  lastStage: 'extract',
  lastProgressMessage: 'Page 1 extraction stopped',
  lastActivityAt: '2026-12-13T10:04:00.000Z',
  nextAttemptAt: '2026-12-13T10:10:00.000Z',
  attemptCount: 2,
  steps: [
    {
      id: 'step-1',
      taskId: 'task-1',
      name: 'etsy-search',
      status: 'blocked',
      retryCount: 2,
      error: 'legacy step error',
      errorCode: 'CAPTCHA',
      failure: {
        ...FAILURE,
        message: 'Step blocked by captcha',
      },
      startedAt: '2026-12-13T10:01:00.000Z',
      completedAt: '2026-12-13T10:04:00.000Z',
    },
  ],
  events: [
    {
      id: 'ev-1',
      taskId: 'task-1',
      at: '2026-12-13T10:00:00.000Z',
      level: 'info',
      type: 'created',
      message: 'Task created',
    },
    {
      id: 'ev-2',
      taskId: 'task-1',
      at: '2026-12-13T10:01:00.000Z',
      level: 'info',
      type: 'accepted',
      stage: 'navigate',
    },
    {
      id: 'ev-3',
      taskId: 'task-1',
      at: '2026-12-13T10:04:00.000Z',
      level: 'error',
      type: 'blocked',
      code: 'CAPTCHA',
      message: 'Solve captcha Bearer another-secret-token',
      stage: 'extract',
      pageIndex: 1,
      url: 'https://www.etsy.com/search?q=ceramic+mug',
    },
    {
      id: 'ev-4',
      taskId: 'task-1',
      at: '2026-12-13T10:05:00.000Z',
      level: 'warning',
      type: 'ingestion_failed',
      message: 'Chunk replay scheduled',
    },
  ],
};

function mockQuery(
  data: ResearchTaskDetail | undefined,
  options: { isLoading?: boolean; error?: unknown } = {},
): { refetch: ReturnType<typeof vi.fn> } {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockReturnValue({
    data,
    isLoading: options.isLoading ?? false,
    error: options.error ?? null,
    refetch,
  });
  return { refetch };
}

function renderDrawer(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeBindingMock.mockReset();
});

describe('TaskDetailDrawer', () => {
  it('loads research.get and renders compact expandable failure, steps, timeline and blocked source page', async () => {
    const user = userEvent.setup();
    mockQuery(DETAIL);

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['research', 'get', { id: 'task-1' }],
      expect.any(Function),
    );
    expect(screen.getByRole('heading', { name: 'Task details' })).toBeInTheDocument();
    expect(screen.getAllByText('Blocked').length).toBeGreaterThan(0);
    expect(screen.getByText('etsy-search')).toBeInTheDocument();
    expect(screen.getByText('Page 1 extraction stopped')).toBeInTheDocument();
    expect(screen.getAllByText('extract').length).toBeGreaterThan(0);
    expect(screen.getByText('Step blocked by captcha')).toBeInTheDocument();

    expect(screen.getAllByText('CAPTCHA').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Bearer \[REDACTED\]/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/super-secret-token/)).not.toBeInTheDocument();
    expect(screen.queryByText(/another-secret-token/)).not.toBeInTheDocument();

    expect(screen.getByText('Steps')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show step etsy-search details' }));
    expect(await screen.findByText('Retries')).toBeInTheDocument();
    expect(screen.getAllByText('Step blocked by captcha').length).toBeGreaterThan(0);

    expect(screen.getByText('Timeline')).toBeInTheDocument();
    expect(screen.getAllByText('Created').length).toBeGreaterThan(0);
    expect(screen.getByText('Accepted by extension')).toBeInTheDocument();
    expect(screen.getByText('Ingestion failed')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show event details: Ingestion failed' }));
    expect(await screen.findByText('Chunk replay scheduled')).toBeInTheDocument();

    const link = screen.getByRole('link', { name: 'Open platform page' });
    expect(link).toHaveAttribute('href', 'https://www.etsy.com/search?q=ceramic+mug');
  });

  it('keeps empty states honest when steps and events are absent', () => {
    mockQuery({
      ...DETAIL,
      status: 'completed',
      progress: 1,
      lastFailure: undefined,
      lastStage: undefined,
      steps: undefined,
      events: undefined,
      completedAt: '2026-12-13T10:10:00.000Z',
    });

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);

    expect(screen.getByText('No failure recorded.')).toBeInTheDocument();
    expect(screen.getByText('No step records yet.')).toBeInTheDocument();
    expect(screen.getByText('No events recorded yet.')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Open platform page' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry now' })).not.toBeInTheDocument();
  });

  it('uses checkpoint resume for continue and rerun mode for failed reruns', async () => {
    const user = userEvent.setup();
    mockQuery(DETAIL);

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);
    const continueButton = screen.getByRole('button', { name: 'Handled — continue' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(screen.queryByText('Handled — retry')).not.toBeInTheDocument();

    await user.click(continueButton);

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('ResearchService.Retry', {
        id: 'task-1',
        mode: 'resume',
      });
    });
  });

  it('offers retry and rerun from start for failed tasks with localized labels', async () => {
    const user = userEvent.setup();
    const failed: ResearchTaskDetail = {
      ...DETAIL,
      status: 'failed',
      lastFailure: {
        code: 'EXTRACTION_FAILED',
        kind: 'permanent',
        message: 'Could not extract listing',
        stage: 'extract',
        retryable: false,
        attempt: 3,
      },
      steps: undefined,
      events: undefined,
    };
    mockQuery(failed);

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Retry now' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rerun from start' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Rerun from start' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledWith('ResearchService.Retry', {
        id: 'task-1',
        mode: 'rerun',
      });
    });
  });

  it('renders Chinese action labels without the removed misleading retry label', () => {
    mockQuery(DETAIL);

    render(
      <I18nProvider initialLocale="zh-CN">
        <TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByRole('heading', { name: '任务详情' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '已处理，继续采集' })).toBeInTheDocument();
    expect(screen.queryByText('已处理，重试')).not.toBeInTheDocument();
    expect(screen.getAllByText('需要处理').length).toBeGreaterThan(0);
  });

  it('localizes known step names and event summaries in Chinese without mixed English prose', async () => {
    const user = userEvent.setup();
    mockQuery({
      ...DETAIL,
      lastFailure: undefined,
      status: 'completed',
      progress: 1,
      steps: [
        {
          id: 'step-collect',
          taskId: 'task-1',
          name: 'collect_marketplace:etsy',
          status: 'completed',
          retryCount: 0,
          startedAt: '2026-12-13T10:01:00.000Z',
          completedAt: '2026-12-13T10:02:00.000Z',
        },
        {
          id: 'step-norm',
          taskId: 'task-1',
          name: 'normalize',
          status: 'completed',
          retryCount: 0,
        },
        {
          id: 'step-persist',
          taskId: 'task-1',
          name: 'persist',
          status: 'completed',
          retryCount: 0,
        },
      ],
      events: [
        {
          id: 'ev-created',
          taskId: 'task-1',
          at: '2026-12-13T10:00:00.000Z',
          level: 'info',
          type: 'created',
          message: 'Task created',
          data: { platforms: ['etsy'] },
        },
        {
          id: 'ev-committed',
          taskId: 'task-1',
          at: '2026-12-13T10:02:00.000Z',
          level: 'info',
          type: 'page_committed',
          stage: 'collect_marketplace:etsy',
          message: 'Committed 11 records for etsy',
          data: { platform: 'etsy', records: 11 },
        },
      ],
    });

    render(
      <I18nProvider initialLocale="zh-CN">
        <TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByText('采集 Etsy')).toBeInTheDocument();
    expect(screen.getByText('归一化数据')).toBeInTheDocument();
    expect(screen.getByText('写入数据库')).toBeInTheDocument();
    expect(screen.queryByText('collect_marketplace:etsy')).not.toBeInTheDocument();
    expect(screen.queryByText('Task created')).not.toBeInTheDocument();
    expect(screen.getByText('已创建')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '展开事件详情：页面已入库' }));
    expect(await screen.findByText('已提交 11 条记录（Etsy）')).toBeInTheDocument();
    expect(screen.queryByText('Committed 11 records for etsy')).not.toBeInTheDocument();
  });

  it('opens failed legacy tasks in the drawer with the error message instead of crashing', () => {
    mockQuery({
      ...DETAIL,
      status: 'cancelled',
      lastStage: 'collect_marketplace:etsy',
      lastFailure: {
        error: 'collection: etsy: A non-empty search query is required.',
        attempt: 4,
        at: '2026-12-17T16:50:50.143Z',
      } as never,
      steps: [
        {
          id: 'step-collect',
          taskId: 'task-1',
          name: 'collect_marketplace:etsy',
          status: 'failed',
          retryCount: 4,
          error: 'A non-empty search query is required.',
          errorCode: 'INVALID_INPUT',
        },
        {
          id: 'step-normalize',
          taskId: 'task-1',
          name: 'normalize',
          status: 'cancelled',
          retryCount: 0,
        },
      ],
      events: [
        {
          id: 'ev-failed',
          taskId: 'task-1',
          at: '2026-12-17T16:50:50.143Z',
          level: 'error',
          type: 'failed',
          code: 'INVALID_INPUT',
          message: 'A non-empty search query is required.',
          stage: 'collect_marketplace:etsy',
        },
      ],
    });

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);

    expect(screen.getByRole('heading', { name: 'Task details' })).toBeInTheDocument();
    expect(screen.getAllByText('Collect Etsy').length).toBeGreaterThan(0);
    expect(
      screen.getAllByText('collection: etsy: A non-empty search query is required.').length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText('Failed').length).toBeGreaterThan(0);
  });

  it('does not query while closed', () => {
    mockQuery(DETAIL);

    renderDrawer(<TaskDetailDrawer taskId={null} onClose={vi.fn()} />);

    expect(useIpcQueryMock).not.toHaveBeenCalled();
  });

  it('shows loading and redacts load errors', () => {
    mockQuery(undefined, { isLoading: true });
    const { rerender } = renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);
    expect(screen.getByText('Loading task details…')).toBeInTheDocument();

    mockQuery(undefined, {
      error: Object.assign(new Error('Bearer secret-token rejected'), { code: 'RATE_LIMITED' }),
    });
    rerender(
      <I18nProvider initialLocale="en">
        <TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />
      </I18nProvider>,
    );

    expect(screen.getByText('Could not load task details')).toBeInTheDocument();
    expect(screen.getByText(/Bearer \[REDACTED\]/)).toBeInTheDocument();
    expect(screen.queryByText(/secret-token/)).not.toBeInTheDocument();
  });

  it('refetches only for task.updated events for the open task', () => {
    const handlers = new Map<string, (payload: unknown) => void>();
    useIpcEventMock.mockImplementation((event: string, handler: (payload: unknown) => void) => {
      handlers.set(event, handler);
    });
    const { refetch } = mockQuery(DETAIL);

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);

    handlers.get('research.task.updated')?.({ id: 'task-2' });
    expect(refetch).not.toHaveBeenCalled();

    handlers.get('research.task.updated')?.({ id: 'task-1' });
    expect(refetch).toHaveBeenCalledTimes(1);
  });
});
