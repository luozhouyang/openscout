import { ResearchTaskDetailSchema } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: () => () => {},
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

import { I18nProvider } from '../../../src/i18n';
import { LegacyTasksDialog } from '../../../src/features/research/legacy-tasks-dialog';

const TASK = {
  id: 'task-1',
  name: 'Botanical wall art validation',
  status: 'completed',
  input: {
    goal: 'Validate botanical wall art demand',
    platforms: ['etsy'],
    targetProfitMargin: 0.35,
    competitionPreference: 'medium',
  },
  platforms: ['etsy', 'temu', 'amazon'],
  progress: 1,
  startedAt: '2026-12-01T00:00:00.000Z',
  completedAt: '2026-12-01T01:00:00.000Z',
  createdAt: '2026-11-30T00:00:00.000Z',
};

/** The real `research.get` IPC shape: the task row plus its step records. */
const DETAIL = ResearchTaskDetailSchema.parse({
  ...TASK,
  steps: [
    {
      id: 'step-1',
      taskId: 'task-1',
      name: 'Collect marketplace listings',
      status: 'completed',
      retryCount: 0,
      startedAt: '2026-12-01T00:00:00.000Z',
      completedAt: '2026-12-01T00:00:01.200Z',
    },
  ],
});

const REPORT = {
  id: 'report-1',
  taskId: 'task-1',
  opportunityIds: [],
  format: 'markdown',
  filePath: '/tmp/report-1.md',
  generatedAt: '2026-12-01T01:00:00.000Z',
  evidenceIds: [],
};

interface QueryResult {
  data?: unknown;
  isLoading?: boolean;
  error?: Error | null;
}

function mockQueries({
  detail = { data: DETAIL, isLoading: false, error: null },
  reports = [REPORT],
}: {
  detail?: QueryResult;
  reports?: unknown[];
} = {}): void {
  useIpcQueryMock.mockImplementation((channel: string) => {
    const fallback = { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    if (channel === 'research.list') {
      return { ...fallback, data: [TASK] };
    }
    if (channel === 'research.get') {
      return { ...fallback, ...detail };
    }
    if (channel === 'reports.list') {
      return { ...fallback, data: reports };
    }
    return fallback;
  });
}

beforeEach(() => {
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockReset();
  mockQueries();
});

function renderDialog(): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <LegacyTasksDialog open onOpenChange={() => {}} />
    </I18nProvider>,
  );
}

describe('LegacyTasksDialog', () => {
  it('shows the selected task steps and its generated report', async () => {
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole('button', { name: /Botanical wall art validation/ }));

    expect(await screen.findByText('Collect marketplace listings')).toBeInTheDocument();
    expect(screen.getByText('amazon')).toBeInTheDocument();
    expect(screen.getByText('1.2 s')).toBeInTheDocument();
    expect(screen.getByText(/markdown/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Open report' }));
    expect(invokeIpcMock).toHaveBeenCalledWith('reports.open', { reportId: 'report-1' });
  });

  it('states honestly when the task has no step records', async () => {
    mockQueries({ detail: { data: TASK, isLoading: false, error: null }, reports: [] });
    const user = userEvent.setup();
    renderDialog();

    await user.click(screen.getByRole('button', { name: /Botanical wall art validation/ }));

    expect(await screen.findByText('No step records yet.')).toBeInTheDocument();
    expect(screen.getByText('No report was generated for this task.')).toBeInTheDocument();
  });
});
