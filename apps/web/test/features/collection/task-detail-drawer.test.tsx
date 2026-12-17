import '@testing-library/jest-dom/vitest';

import type { ResearchTaskDetail } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { TaskDetailDrawer } from '../../../src/features/collection/task-detail-drawer';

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
  invokeIpcMock.mockReset();
});

describe('TaskDetailDrawer', () => {
  it('loads research.get and renders failure, steps, timeline and blocked source page', () => {
    mockQuery(DETAIL);

    renderDrawer(<TaskDetailDrawer taskId="task-1" onClose={vi.fn()} />);

    expect(useIpcQueryMock).toHaveBeenCalledWith('research.get', { id: 'task-1' });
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
    expect(screen.getByText('Retries')).toBeInTheDocument();
    expect(screen.getByText('Step blocked by captcha')).toBeInTheDocument();

    expect(screen.getByText('Timeline')).toBeInTheDocument();
    expect(screen.getAllByText('Created').length).toBeGreaterThan(0);
    expect(screen.getByText('Accepted by extension')).toBeInTheDocument();
    expect(screen.getByText('Ingestion failed')).toBeInTheDocument();
    expect(screen.getByText('Chunk replay scheduled')).toBeInTheDocument();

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
      expect(invokeIpcMock).toHaveBeenCalledWith('research.retry', {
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
      expect(invokeIpcMock).toHaveBeenCalledWith('research.retry', {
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
