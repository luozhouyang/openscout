import { render, screen, within } from '@testing-library/react';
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
      sendMessage: vi.fn(),
    },
    windows: { update: vi.fn() },
    permissions: {
      contains: vi.fn(),
      request: vi.fn(),
    },
  },
}));

import { browser } from 'wxt/browser';

import { defaultPlatformStatusTable, type PlatformStatusTable } from '../../platforms/status';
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
    platformStatuses: defaultPlatformStatusTable(),
  };
}

function stateWithPlatforms(platformStatuses: PlatformStatusTable) {
  return { ...state(null), platformStatuses };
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

describe('popup platform status', () => {
  async function openPlatformsTab() {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: '平台' }));
    return user;
  }

  it('lists every platform with its enablement and login state', async () => {
    await openPlatformsTab();

    expect(screen.getByText('平台状态')).toBeInTheDocument();
    for (const id of [
      'tiktok',
      'pinterest',
      'reddit',
      'instagram',
      'youtube',
      'x',
      'etsy',
      'temu',
      'amazon',
    ]) {
      expect(screen.getByTestId(`platform-row-${id}`)).toBeInTheDocument();
    }

    const etsy = screen.getByTestId('platform-row-etsy');
    expect(within(etsy).getByText(/已启用/)).toBeInTheDocument();
    expect(within(etsy).getByText('未检测')).toBeInTheDocument();
    expect(within(etsy).getByRole('button', { name: '停用' })).toBeInTheDocument();

    const reddit = screen.getByTestId('platform-row-reddit');
    expect(within(reddit).getByText(/已停用/)).toBeInTheDocument();
    expect(within(reddit).getByRole('button', { name: '启用' })).toBeInTheDocument();

    const amazon = screen.getByTestId('platform-row-amazon');
    expect(within(amazon).getByText('不可用')).toBeInTheDocument();
    expect(within(amazon).getByText(/采集器未支持，暂不能检测/)).toBeInTheDocument();
    expect(within(amazon).getByRole('button', { name: '启用' })).toBeDisabled();
    expect(within(amazon).getByRole('button', { name: '检查' })).toBeDisabled();
    expect(within(amazon).getByRole('button', { name: '打开登录页' })).toBeEnabled();
  });

  it('requests a social host permission before enabling the platform', async () => {
    permissions.request.mockResolvedValue(true);
    const user = await openPlatformsTab();
    const reddit = screen.getByTestId('platform-row-reddit');

    await user.click(within(reddit).getByRole('button', { name: '启用' }));

    expect(permissions.contains).not.toHaveBeenCalled();
    expect(permissions.request).toHaveBeenCalledWith({
      origins: ['https://*.reddit.com/*'],
    });
    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'platform.status.setEnabled',
      platform: 'reddit',
      enabled: true,
    });
    const requestIndex = mocks.sendInternalRequest.mock.calls.findIndex(
      ([message]) => (message as { action?: string }).action === 'platform.status.setEnabled',
    );
    expect(permissions.request.mock.invocationCallOrder[0] ?? 0).toBeLessThan(
      mocks.sendInternalRequest.mock.invocationCallOrder[requestIndex] ?? Number.POSITIVE_INFINITY,
    );
  });

  it('leaves the platform disabled when the host permission is denied', async () => {
    permissions.request.mockResolvedValue(false);
    const user = await openPlatformsTab();
    const reddit = screen.getByTestId('platform-row-reddit');

    await user.click(within(reddit).getByRole('button', { name: '启用' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '未获得 Reddit 的站点授权，平台未启用。',
    );
    expect(
      mocks.sendInternalRequest.mock.calls.some(
        ([message]) => (message as { action?: string }).action === 'platform.status.setEnabled',
      ),
    ).toBe(false);
  });

  it('enables a marketplace without requesting an optional host permission', async () => {
    const table = defaultPlatformStatusTable();
    table.etsy = { enabled: false, login: 'unknown' };
    mocks.sendInternalRequest.mockResolvedValue({ ok: true, state: stateWithPlatforms(table) });

    const user = await openPlatformsTab();
    const etsy = screen.getByTestId('platform-row-etsy');
    await user.click(within(etsy).getByRole('button', { name: '启用' }));

    expect(permissions.request).not.toHaveBeenCalled();
    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'platform.status.setEnabled',
      platform: 'etsy',
      enabled: true,
    });
  });

  it('opens the login page in a new tab and marks the waiting state', async () => {
    const create = browser.tabs.create as unknown as ReturnType<typeof vi.fn>;
    create.mockResolvedValue({ id: 7 });
    const user = await openPlatformsTab();
    const reddit = screen.getByTestId('platform-row-reddit');

    await user.click(within(reddit).getByRole('button', { name: '打开登录页' }));

    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: 'https://www.reddit.com/login/',
    });
    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'platform.status.loginOpened',
      platform: 'reddit',
      tabId: 7,
    });
  });

  it('does not promise automatic detection when opening the Amazon login page', async () => {
    const create = browser.tabs.create as unknown as ReturnType<typeof vi.fn>;
    create.mockResolvedValue({ id: 88 });
    const user = await openPlatformsTab();
    const amazon = screen.getByTestId('platform-row-amazon');

    await user.click(within(amazon).getByRole('button', { name: '打开登录页' }));

    expect(browser.tabs.create).toHaveBeenCalledWith({
      url: 'https://www.amazon.com/ap/signin',
    });
    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'platform.status.loginOpened',
      platform: 'amazon',
      tabId: 88,
    });
    expect(
      await screen.findByText(/该平台采集器尚未支持，暂时无法自动检测登录状态/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/完成登录后状态会自动更新/)).not.toBeInTheDocument();
  });

  it('shows the waiting-for-login state after the login page was opened', async () => {
    const table = defaultPlatformStatusTable();
    table.reddit = {
      enabled: true,
      login: 'logged_out',
      openLoginAt: new Date().toISOString(),
    };
    mocks.sendInternalRequest.mockResolvedValue({ ok: true, state: stateWithPlatforms(table) });

    await openPlatformsTab();

    expect(
      within(screen.getByTestId('platform-row-reddit')).getByText('等待登录'),
    ).toBeInTheDocument();
  });

  it('focuses an existing platform tab and asks the content script to report', async () => {
    const query = browser.tabs.query as unknown as ReturnType<typeof vi.fn>;
    const sendMessage = browser.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>;
    query.mockResolvedValue([{ id: 5, windowId: 2, url: 'https://www.reddit.com/' }]);
    sendMessage.mockResolvedValue({ ok: true });

    const user = await openPlatformsTab();
    await user.click(
      within(screen.getByTestId('platform-row-reddit')).getByRole('button', { name: '检查' }),
    );

    expect(query).toHaveBeenCalledWith({ url: 'https://*.reddit.com/*' });
    expect(browser.tabs.update).toHaveBeenCalledWith(5, { active: true });
    expect(browser.windows.update).toHaveBeenCalledWith(2, { focused: true });
    expect(sendMessage).toHaveBeenCalledWith(5, { type: 'platform.status.check' });
    expect(await screen.findByText(/已请求 Reddit 页面上报登录状态/)).toBeInTheDocument();
  });

  it('finds a legacy twitter.com tab when checking X', async () => {
    const query = browser.tabs.query as unknown as ReturnType<typeof vi.fn>;
    const sendMessage = browser.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>;
    query.mockImplementation(async ({ url }: { url: string }) =>
      url === 'https://twitter.com/*'
        ? [{ id: 9, windowId: 3, url: 'https://twitter.com/home' }]
        : [],
    );
    sendMessage.mockResolvedValue({ ok: true });

    const user = await openPlatformsTab();
    await user.click(
      within(screen.getByTestId('platform-row-x')).getByRole('button', { name: '检查' }),
    );

    expect(query).toHaveBeenCalledWith({ url: 'https://x.com/*' });
    expect(query).toHaveBeenCalledWith({ url: 'https://twitter.com/*' });
    expect(browser.tabs.update).toHaveBeenCalledWith(9, { active: true });
    expect(browser.windows.update).toHaveBeenCalledWith(3, { focused: true });
    expect(sendMessage).toHaveBeenCalledWith(9, { type: 'platform.status.check' });
  });

  it('opens the platform home page when no matching tab exists', async () => {
    const query = browser.tabs.query as unknown as ReturnType<typeof vi.fn>;
    query.mockResolvedValue([]);

    const user = await openPlatformsTab();
    await user.click(
      within(screen.getByTestId('platform-row-youtube')).getByRole('button', { name: '检查' }),
    );

    expect(browser.tabs.create).toHaveBeenCalledWith({ url: 'https://www.youtube.com/' });
    expect(await screen.findByText(/已打开 YouTube 页面/)).toBeInTheDocument();
  });
});
