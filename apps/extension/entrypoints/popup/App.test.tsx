import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendInternalRequest: vi.fn(),
  onStateChanged: vi.fn(),
}));

vi.mock('../../messaging/internal', () => ({
  INTERNAL_MESSAGE_TYPE: 'pi.internal',
  sendInternalRequest: mocks.sendInternalRequest,
  onStateChanged: mocks.onStateChanged,
}));

vi.mock('wxt/browser', () => ({
  browser: {
    runtime: {
      id: 'extension-id',
      getURL: (path: string) =>
        'chrome-extension://extension-id' + (path.startsWith('/') ? path : '/' + path),
    },
    tabs: {
      create: vi.fn(),
      query: vi.fn().mockResolvedValue([]),
      update: vi.fn(),
    },
    windows: { update: vi.fn() },
    permissions: {
      contains: vi.fn(),
      request: vi.fn(),
    },
  },
}));

import { browser } from 'wxt/browser';

import { App } from './App';

/** WXT types the callback overload; tests only need the promise form. */
const permissions = browser.permissions as unknown as {
  contains: ReturnType<typeof vi.fn>;
  request: ReturnType<typeof vi.fn>;
};

function state(lastErrorCode: string | null) {
  return {
    connection: 'connected' as const,
    connectionError: null,
    extensionId: 'extension-id',
    tasks: [],
    activeTask: null,
    resultCount: 0,
    unsyncedQuickCount: 0,
    quickAddLastError: null,
    lastErrorCode,
    schedules: [],
    dueReminderCount: 0,
    pacing: [],
  };
}

beforeEach(() => {
  mocks.sendInternalRequest.mockReset();
  mocks.onStateChanged.mockReset();
  permissions.contains.mockReset().mockResolvedValue(true);
  permissions.request.mockReset().mockResolvedValue(true);
  mocks.onStateChanged.mockReturnValue(() => undefined);
  mocks.sendInternalRequest.mockResolvedValue({ ok: true, state: state('EXTRACTION_FAILED') });
});

describe('popup App', () => {
  it('shows the last persisted task error code', async () => {
    render(<App />);

    expect(await screen.findByText('EXTRACTION_FAILED')).toBeInTheDocument();
    expect(screen.getByText(/最近错误码/)).toBeInTheDocument();
  });

  it('does not render a stale error label when there is no error code', async () => {
    mocks.sendInternalRequest.mockResolvedValue({ ok: true, state: state(null) });

    render(<App />);

    expect(await screen.findByText(/暂无进行中的任务/)).toBeInTheDocument();
    expect(screen.queryByText(/最近错误码/)).not.toBeInTheDocument();
  });

  it('shows the last quick add failure until a later success', async () => {
    mocks.sendInternalRequest.mockResolvedValue({
      ok: true,
      state: {
        ...state(null),
        quickAddLastError: {
          message: '未找到该商品详情，请刷新后重试',
          at: '2026-12-11T08:00:00.000Z',
        },
      },
    });

    render(<App />);

    expect(await screen.findByText(/最近添加失败/)).toHaveTextContent('未找到该商品详情');
  });

  it('shows pending reminders and opens the schedules tab', async () => {
    mocks.sendInternalRequest.mockResolvedValue({
      ok: true,
      state: {
        ...state(null),
        dueReminderCount: 2,
      },
    });

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText(/有定时任务待运行/)).toBeInTheDocument();
    expect(screen.getByText(/2 个定时采集计划/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: '查看定时采集' }));
    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: 'chrome-extension://extension-id/options.html#schedules',
    });
  });

  it('offers retry sync for a paused session', async () => {
    const session = {
      taskId: 'session:00000000-0000-4000-8000-000000000000',
      kind: 'session',
      name: '手动采集: mug',
      status: 'completed',
      platform: 'etsy',
      recordsCollected: 12,
      syncPaused: true,
      updatedAt: '2026-12-12T00:00:00.000Z',
    };
    mocks.sendInternalRequest.mockResolvedValue({
      ok: true,
      state: { ...state(null), tasks: [session] },
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('tab', { name: '历史' }));
    await user.click(await screen.findByTestId('session-retry-sync'));

    expect(mocks.sendInternalRequest).toHaveBeenLastCalledWith({
      type: 'pi.internal',
      action: 'session.retry-sync',
      sessionId: session.taskId,
    });
    expect(await screen.findByText('已重新开始同步。')).toBeInTheDocument();
  });

  it('shows the unsynced quick count and hides quick tasks from history', async () => {
    mocks.sendInternalRequest.mockResolvedValue({
      ok: true,
      state: {
        ...state(null),
        unsyncedQuickCount: 1,
        tasks: [
          {
            taskId: 'quick:1',
            kind: 'quick',
            name: '快速采集 · Wall art',
            status: 'completed',
            recordsCollected: 1,
            updatedAt: '2026-12-09T00:00:00.000Z',
          },
        ],
      },
    });

    const user = userEvent.setup();
    render(<App />);

    expect(await screen.findByText('待同步 1 条')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: '历史' }));
    expect(screen.queryByText('快速采集 · Wall art')).not.toBeInTheDocument();
  });

  it('shows a desktop session request only when one is pending', async () => {
    render(<App />);

    expect(await screen.findByText(/暂无进行中的任务/)).toBeInTheDocument();
    expect(screen.queryByTestId('popup-session-request')).not.toBeInTheDocument();
  });

  it('requests the host permission before starting a pending session', async () => {
    const request = {
      requestId: 'request-1',
      platform: 'reddit' as const,
      query: 'mug',
      subject: { type: 'keyword' as const, id: 'keyword-1' },
    };
    permissions.request.mockResolvedValue(true);
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'social.session.pending') {
        return Promise.resolve({ ok: true, state: state(null), pending: request });
      }
      if (message.action === 'social.session.start') {
        return Promise.resolve({
          ok: true,
          state: state(null),
          session: { sessionId: 'session:00000000-0000-4000-8000-000000000000', tabId: 3 },
        });
      }
      return Promise.resolve({ ok: true, state: state(null) });
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '授权并开始会话' }));

    expect(await screen.findByText(/会话已开始/)).toBeInTheDocument();
    // The request must be the first permission call so the click gesture is
    // still alive; contains is only for display, never before request.
    expect(permissions.contains).not.toHaveBeenCalled();
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ['https://*.reddit.com/*'],
    });

    const startIndex = mocks.sendInternalRequest.mock.calls.findIndex(
      ([message]) => (message as { action?: string }).action === 'social.session.start',
    );
    expect(startIndex).toBeGreaterThanOrEqual(0);
    expect(permissions.request.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      mocks.sendInternalRequest.mock.invocationCallOrder[startIndex] ?? Number.POSITIVE_INFINITY,
    );
    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'social.session.start',
      requestId: 'request-1',
    });
    expect(screen.queryByTestId('popup-session-request')).not.toBeInTheDocument();
  });

  it('does not start a session when the host permission is denied', async () => {
    permissions.request.mockResolvedValue(false);
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'social.session.pending') {
        return Promise.resolve({
          ok: true,
          state: state(null),
          pending: {
            requestId: 'request-1',
            platform: 'reddit',
            query: 'mug',
            subject: { type: 'keyword', id: 'keyword-1' },
          },
        });
      }
      return Promise.resolve({ ok: true, state: state(null) });
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '授权并开始会话' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('未获得站点授权');
    expect(
      mocks.sendInternalRequest.mock.calls.some(
        ([message]) => (message as { action?: string }).action === 'social.session.start',
      ),
    ).toBe(false);
    expect(screen.getByTestId('popup-session-request')).toBeInTheDocument();
  });

  it('shows a localized error when the background cannot arm the session', async () => {
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'social.session.pending') {
        return Promise.resolve({
          ok: true,
          state: state(null),
          pending: {
            requestId: 'request-1',
            platform: 'reddit',
            query: 'mug',
            subject: { type: 'keyword', id: 'keyword-1' },
          },
        });
      }
      if (message.action === 'social.session.start') {
        return Promise.resolve({
          ok: false,
          error: 'the social page is not ready',
          code: 'CONTENT_NOT_READY',
        });
      }
      return Promise.resolve({ ok: true, state: state(null) });
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '授权并开始会话' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('社交页面尚未就绪');
    expect(screen.getByTestId('popup-session-request')).toBeInTheDocument();
  });
});
