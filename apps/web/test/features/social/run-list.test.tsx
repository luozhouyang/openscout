import '@testing-library/jest-dom/vitest';

import type { SocialCaptureRunSummary } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { SocialRunList } from '../../../src/features/social/run-list';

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

const RUNNING: SocialCaptureRunSummary = {
  id: 'run-1',
  platform: 'reddit',
  mode: 'task',
  status: 'running',
  query: 'ceramic mug',
  subject: { type: 'keyword', id: 'keyword-1' },
  postCount: 12,
  commentCount: 4,
  errorCount: 0,
  warnings: ['Rate limit warning from the platform'],
  errors: [],
  startedAt: '2026-12-11T10:00:00.000Z',
  createdAt: '2026-12-11T09:59:00.000Z',
};

const FAILED: SocialCaptureRunSummary = {
  id: 'run-2',
  platform: 'youtube',
  mode: 'task',
  status: 'failed',
  postCount: 0,
  commentCount: 0,
  errorCount: 1,
  warnings: [],
  errors: [{ code: 'HOST_PERMISSION_DENIED', message: 'Host permission missing' }],
  startedAt: '2026-12-11T11:00:00.000Z',
  completedAt: '2026-12-11T11:01:00.000Z',
  createdAt: '2026-12-11T10:59:00.000Z',
};

interface RunsState {
  data?: { runs: SocialCaptureRunSummary[]; truncated: boolean } | undefined;
  isLoading?: boolean;
  error?: Error | null;
}

function mockRuns(state: RunsState = {}): { refetch: ReturnType<typeof vi.fn> } {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel !== 'social.listCaptures') {
      throw new Error(`unexpected channel: ${String(channel)}`);
    }
    return {
      data: 'data' in state ? state.data : { runs: [RUNNING, FAILED], truncated: false },
      isLoading: state.isLoading === true,
      error: state.error ?? null,
      refetch,
    };
  });
  return { refetch };
}

function renderRuns(): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <SocialRunList />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('SocialRunList', () => {
  it('renders status, counts, warnings, errors and cancel only for active runs', () => {
    mockRuns();
    invokeIpcMock.mockResolvedValue({ ...RUNNING, status: 'cancelled' });

    renderRuns();

    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('12 posts · 4 comments')).toBeInTheDocument();
    expect(screen.getByText('0 posts · 0 comments')).toBeInTheDocument();
    expect(screen.getByText('Rate limit warning from the platform')).toBeInTheDocument();
    expect(screen.getByText('HOST_PERMISSION_DENIED')).toBeInTheDocument();
    expect(screen.getByText('Host permission missing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel run run-1' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Cancel run run-2' })).not.toBeInTheDocument();
  });

  it('cancels an active run and refreshes the list', async () => {
    const user = userEvent.setup();
    const { refetch } = mockRuns();
    invokeIpcMock.mockResolvedValue({ ...RUNNING, status: 'cancelled' });

    renderRuns();
    await user.click(screen.getByRole('button', { name: 'Cancel run run-1' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('social.cancelCapture', { runId: 'run-1' });
    });
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('refreshes when social.capture.updated arrives', async () => {
    const { refetch } = mockRuns();
    renderRuns();

    const subscription = useIpcEventMock.mock.calls.find(
      (call) => call[0] === 'social.capture.updated',
    );
    expect(subscription).toBeDefined();
    const handler = subscription?.[1] as ((payload: SocialCaptureRunSummary) => void) | undefined;

    await act(async () => {
      handler?.(RUNNING);
    });

    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('renders honest loading, empty and error states', async () => {
    mockRuns({ data: undefined, isLoading: true });
    const { unmount } = renderRuns();
    expect(screen.getByText('Loading capture runs…')).toBeInTheDocument();
    unmount();

    mockRuns({ data: { runs: [], truncated: false } });
    const empty = renderRuns();
    expect(screen.getByText('No capture runs yet')).toBeInTheDocument();
    expect(screen.queryByText('12 posts · 4 comments')).not.toBeInTheDocument();
    empty.unmount();

    const error = Object.assign(new Error('capture runs unavailable'), {
      code: 'INTERNAL_ERROR',
    });
    const refetch = mockRuns({ data: undefined, error }).refetch;
    renderRuns();
    expect(screen.getByText('Could not load capture runs')).toBeInTheDocument();
    expect(screen.getByText('INTERNAL_ERROR: capture runs unavailable')).toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('shows a cancel failure instead of pretending the run stopped', async () => {
    const user = userEvent.setup();
    mockRuns();
    invokeIpcMock.mockRejectedValue(
      Object.assign(new Error('extension is not connected'), { code: 'EXTENSION_OFFLINE' }),
    );

    renderRuns();
    await user.click(screen.getByRole('button', { name: 'Cancel run run-1' }));

    expect(await screen.findByText('Could not cancel the capture')).toBeInTheDocument();
    expect(screen.getByText('EXTENSION_OFFLINE: extension is not connected')).toBeInTheDocument();
  });
});
