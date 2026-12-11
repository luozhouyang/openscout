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
  },
}));

import { browser } from 'wxt/browser';

import { App } from './App';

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
});
