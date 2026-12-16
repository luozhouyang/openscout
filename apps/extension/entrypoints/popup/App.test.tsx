import { DESKTOP_LAUNCH_URL } from '@product-scout/contracts';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendInternalRequest: vi.fn(),
  onStateChanged: vi.fn(),
  requestSocialDebugStatus: vi.fn(),
  requestSocialDebugExport: vi.fn(),
  createObjectURL: vi.fn((_blob: Blob) => 'blob:social-debug'),
}));

vi.mock('../../messaging/internal', () => ({
  INTERNAL_MESSAGE_TYPE: 'pi.internal',
  sendInternalRequest: mocks.sendInternalRequest,
  onStateChanged: mocks.onStateChanged,
  requestSocialDebugStatus: mocks.requestSocialDebugStatus,
  requestSocialDebugExport: mocks.requestSocialDebugExport,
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

import {
  defaultPlatformStatusTable,
  type PlatformStatusTable,
} from '../../src/platforms/status.ts';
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
  mocks.requestSocialDebugStatus
    .mockReset()
    .mockResolvedValue({ ok: true, enabled: false, count: 0, bytes: 0, dropped: 0 });
  mocks.requestSocialDebugExport
    .mockReset()
    .mockResolvedValue({ ok: false, code: 'DEBUG_UNAVAILABLE', error: 'not reachable' });
  (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue([]);
  (browser.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>)
    .mockReset()
    .mockResolvedValue(undefined);
  (browser.tabs.create as unknown as ReturnType<typeof vi.fn>)
    .mockReset()
    .mockResolvedValue(undefined);
  (browser.tabs.update as unknown as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue({});
  (browser.windows.update as unknown as ReturnType<typeof vi.fn>).mockReset().mockResolvedValue({});
  mocks.createObjectURL.mockClear();
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: mocks.createObjectURL,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    value: vi.fn(),
  });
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

  it('shows a short error summary for a failed history item', async () => {
    mocks.sendInternalRequest.mockResolvedValue({
      ok: true,
      state: {
        ...state(null),
        tasks: [
          {
            taskId: 'task-failed',
            name: 'etsy search: mug',
            status: 'failed',
            platform: 'etsy',
            recordsCollected: 0,
            errorCode: 'CAPTCHA',
            error: 'Etsy returned a captcha challenge for https://www.etsy.com/search?q=mug',
            updatedAt: '2026-12-13T00:00:00.000Z',
          },
        ],
      },
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('tab', { name: '历史' }));

    expect(
      await screen.findByText('平台要求验证码，请在浏览器中完成验证后重试。'),
    ).toBeInTheDocument();
    // The card deliberately shows a summary, never the raw error payload.
    expect(screen.queryByText(/captcha challenge/)).not.toBeInTheDocument();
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

describe('popup re-authorization', () => {
  function connectionState(
    connection: 'connected' | 'unauthorized' | 'desktop-offline' | 'disconnected' | 'pairing',
  ) {
    return { ...state(null), connection };
  }

  it('shows the re-authorize button for an unauthorized channel and starts a repair handshake', async () => {
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'channel.repair') {
        return Promise.resolve({ ok: true, state: connectionState('pairing') });
      }
      return Promise.resolve({ ok: true, state: connectionState('unauthorized') });
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '重新授权' }));

    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'channel.repair',
    });
    expect(
      mocks.sendInternalRequest.mock.calls.some(
        ([message]) => (message as { action?: string }).action === 'channel.reconnect',
      ),
    ).toBe(false);
    expect(
      await screen.findByText('已请求重新授权，请在桌面应用中点击“允许”。'),
    ).toBeInTheDocument();
  });

  it('shows a reconnected notice when the repair already restored the channel', async () => {
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'channel.repair') {
        return Promise.resolve({ ok: true, state: connectionState('connected') });
      }
      return Promise.resolve({ ok: true, state: connectionState('unauthorized') });
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '重新授权' }));

    expect(await screen.findByText('已重新连接桌面应用。')).toBeInTheDocument();
  });

  it('keeps the unauthorized guidance when the repair is still rejected', async () => {
    mocks.sendInternalRequest.mockResolvedValue({
      ok: true,
      state: connectionState('unauthorized'),
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '重新授权' }));

    expect(
      await screen.findByText('授权已失效，请点击“重新授权”并在桌面应用中点击“允许”。'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '重新授权' })).toBeInTheDocument();
  });

  it('launches the desktop when the repair handshake finds it offline', async () => {
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'channel.repair') {
        return Promise.resolve({ ok: true, state: connectionState('desktop-offline') });
      }
      if (message.action === 'desktop.launch') {
        return Promise.resolve({ ok: true, state: connectionState('pairing') });
      }
      return Promise.resolve({ ok: true, state: connectionState('unauthorized') });
    });

    const user = userEvent.setup();
    render(<App />);

    await user.click(await screen.findByRole('button', { name: '重新授权' }));

    expect(browser.tabs.create).toHaveBeenCalledWith({ url: DESKTOP_LAUNCH_URL });
    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'desktop.launch',
    });
    expect(
      await screen.findByText('已请求重新授权，请在桌面应用中点击“允许”。'),
    ).toBeInTheDocument();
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
    expect(within(amazon).queryByText('不可用')).not.toBeInTheDocument();
    expect(within(amazon).getByText(/已停用/)).toBeInTheDocument();
    expect(within(amazon).getByText('未检测')).toBeInTheDocument();
    expect(within(amazon).getByRole('button', { name: '启用' })).toBeEnabled();
    expect(within(amazon).getByRole('button', { name: '检查' })).toBeEnabled();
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

  it('opens the Amazon login page and promises status detection', async () => {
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
    expect(await screen.findByText(/完成登录后状态会自动更新/)).toBeInTheDocument();
    expect(screen.queryByText(/该平台采集器尚未支持/)).not.toBeInTheDocument();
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

describe('popup developer debug tools', () => {
  function debugState(enabled: boolean) {
    mocks.sendInternalRequest.mockImplementation(
      (message: { action: string; enabled?: boolean }) => {
        if (message.action === 'social.debug.status') {
          return Promise.resolve({ ok: true, state: state(null), debug: { enabled } });
        }
        if (message.action === 'social.debug.setEnabled') {
          return Promise.resolve({
            ok: true,
            state: state(null),
            debug: { enabled: message.enabled === true },
          });
        }
        return Promise.resolve({ ok: true, state: state(null) });
      },
    );
  }

  async function openPlatformsTab() {
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: '平台' }));
    return user;
  }

  it('stores the debug recording toggle through the background', async () => {
    debugState(false);
    const user = await openPlatformsTab();

    await user.click(screen.getByLabelText('记录调试响应'));

    expect(mocks.sendInternalRequest).toHaveBeenCalledWith({
      type: 'pi.internal',
      action: 'social.debug.setEnabled',
      enabled: true,
    });
    expect(await screen.findByText(/已开启调试记录/)).toBeInTheDocument();
  });

  it('shows the content-script count when recording is on', async () => {
    debugState(true);
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 11, windowId: 1, url: 'https://www.reddit.com/r/mugs/' },
    ]);
    mocks.requestSocialDebugStatus.mockResolvedValue({
      ok: true,
      enabled: true,
      count: 3,
      bytes: 2048,
      dropped: 1,
    });

    await openPlatformsTab();

    expect(await screen.findByTestId('popup-debug-status')).toHaveTextContent(
      '已记录 3 条 · 2.0 KiB · 已丢弃 1 条',
    );
    expect(mocks.requestSocialDebugStatus).toHaveBeenCalledWith(11);
  });

  it('downloads the exported debug buffer as a named JSON file', async () => {
    debugState(true);
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 11, windowId: 1, url: 'https://www.reddit.com/r/mugs/' },
    ]);
    mocks.requestSocialDebugStatus.mockResolvedValue({
      ok: true,
      enabled: true,
      count: 1,
      bytes: 10,
      dropped: 0,
    });
    mocks.requestSocialDebugExport.mockResolvedValue({
      ok: true,
      platform: 'reddit',
      pageUrl: 'https://www.reddit.com/r/mugs/',
      capturedAt: '2026-12-12T00:00:00.000Z',
      responses: [
        {
          url: 'https://www.reddit.com/svc/shreddit/search',
          status: 200,
          contentType: 'application/json',
          body: { ok: true },
          pageUrl: 'https://www.reddit.com/r/mugs/',
          capturedAt: '2026-12-12T00:00:00.000Z',
        },
      ],
      dropped: 0,
    });
    const downloads: { name: string; href: string }[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push({ name: this.download, href: this.href });
    });

    const user = await openPlatformsTab();
    await user.click(screen.getByRole('button', { name: '导出最近响应' }));

    expect(await screen.findByText('已导出 1 条响应。')).toBeInTheDocument();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]?.name).toBe('social-debug-reddit-2026-12-12T00-00-00-000Z.json');
    expect(downloads[0]?.href).toBe('blob:social-debug');
    expect(mocks.createObjectURL).toHaveBeenCalledTimes(1);
    expect(mocks.requestSocialDebugExport).toHaveBeenCalledWith(11);

    // The downloaded document is the export shape, not the popup message
    // wrapper: no ok:true.
    const blob = mocks.createObjectURL.mock.calls[0]?.[0] as Blob;
    const parsed = JSON.parse(await blob.text()) as Record<string, unknown>;
    expect(parsed).toEqual({
      platform: 'reddit',
      pageUrl: 'https://www.reddit.com/r/mugs/',
      capturedAt: '2026-12-12T00:00:00.000Z',
      responses: [
        {
          url: 'https://www.reddit.com/svc/shreddit/search',
          status: 200,
          contentType: 'application/json',
          body: { ok: true },
          pageUrl: 'https://www.reddit.com/r/mugs/',
          capturedAt: '2026-12-12T00:00:00.000Z',
        },
      ],
      dropped: 0,
    });
    expect(parsed).not.toHaveProperty('ok');
    click.mockRestore();
  });

  it('explains an empty debug buffer instead of downloading', async () => {
    debugState(true);
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 11, windowId: 1, url: 'https://www.reddit.com/r/mugs/' },
    ]);
    mocks.requestSocialDebugStatus.mockResolvedValue({
      ok: true,
      enabled: true,
      count: 0,
      bytes: 0,
      dropped: 0,
    });
    mocks.requestSocialDebugExport.mockResolvedValue({
      ok: true,
      platform: 'reddit',
      pageUrl: 'https://www.reddit.com/r/mugs/',
      capturedAt: '2026-12-12T00:00:00.000Z',
      responses: [],
      dropped: 0,
    });
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined);

    const user = await openPlatformsTab();
    await user.click(screen.getByRole('button', { name: '导出最近响应' }));

    expect(await screen.findByText(/还没有记录到响应/)).toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();
    click.mockRestore();
  });

  it('rejects an export when the active tab is not a social page', async () => {
    debugState(true);
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 12, windowId: 1, url: 'https://example.com/' },
    ]);

    const user = await openPlatformsTab();
    await user.click(screen.getByRole('button', { name: '导出最近响应' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '当前标签页不是支持的社交页面，无法记录或导出。',
    );
    expect(mocks.requestSocialDebugExport).not.toHaveBeenCalled();
  });
});

describe('popup marketplace page probe', () => {
  function probeState() {
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'social.debug.status') {
        return Promise.resolve({ ok: true, state: state(null), debug: { enabled: false } });
      }
      return Promise.resolve({ ok: true, state: state(null) });
    });
  }

  const probeItems = Array.from({ length: 24 }, (_, index) => ({
    id: `listing-${index}`,
    title: `Mug ${index}`,
    price: 10 + index,
    currency: 'USD',
    rating: 4.5,
    reviewCount: 3,
    image: true,
    url: `https://www.etsy.com/listing/${index}/mug`,
    seller: null,
  }));

  async function openEtsyTab() {
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 21, windowId: 1, url: 'https://www.etsy.com/search?q=mug' },
    ]);
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: '平台' }));
    return user;
  }

  it('summarizes the active page and refreshes the row', async () => {
    probeState();
    (browser.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      platform: 'etsy',
      pageType: 'search',
      items: probeItems,
      completeness: 0.78,
      coverage: {
        id: 24,
        title: 24,
        price: 24,
        currency: 24,
        rating: 24,
        reviewCount: 24,
        image: 24,
        url: 24,
        seller: 0,
      },
      warnings: ['search: one card skipped', 'search: image missing'],
    });

    const user = await openEtsyTab();
    const etsy = screen.getByTestId('platform-row-etsy');
    await user.click(within(etsy).getByRole('button', { name: '测试当前页' }));

    expect(await screen.findByTestId('platform-probe-etsy')).toHaveTextContent(
      '搜索页 · 24 条 · 完整度 78% · 字段 8/9 · 2 条警告',
    );
    expect(browser.tabs.sendMessage).toHaveBeenCalledWith(21, { type: 'platform.probe' });
    const stateRequests = mocks.sendInternalRequest.mock.calls.filter(
      ([message]) => (message as { action?: string }).action === 'state.request',
    );
    expect(stateRequests.length).toBeGreaterThanOrEqual(2);
  });

  it('localizes a blocked page error', async () => {
    probeState();
    (browser.tabs.sendMessage as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: false,
      errorCode: 'CAPTCHA',
      message: 'The page requires human verification',
      retryable: false,
      reason: 'captcha',
    });

    const user = await openEtsyTab();
    await user.click(
      within(screen.getByTestId('platform-row-etsy')).getByRole('button', {
        name: '测试当前页',
      }),
    );

    expect(await screen.findByTestId('platform-probe-etsy')).toHaveTextContent(
      '页面被验证码或访问限制拦截',
    );
  });

  it('enables the probe only on the matching marketplace tab', async () => {
    probeState();
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 22, windowId: 1, url: 'https://www.temu.com/search_result.html?search_key=mug' },
    ]);

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: '平台' }));

    expect(
      within(screen.getByTestId('platform-row-temu')).getByRole('button', {
        name: '测试当前页',
      }),
    ).toBeEnabled();
    expect(
      within(screen.getByTestId('platform-row-etsy')).getByRole('button', {
        name: '测试当前页',
      }),
    ).toBeDisabled();
    expect(
      within(screen.getByTestId('platform-row-amazon')).getByRole('button', {
        name: '测试当前页',
      }),
    ).toBeDisabled();
  });

  it('shows Amazon login status and enables the probe on an Amazon tab', async () => {
    const table = defaultPlatformStatusTable();
    table.amazon = {
      enabled: true,
      login: 'logged_in',
      checkedAt: '2026-12-12T10:00:00.000Z',
    };
    mocks.sendInternalRequest.mockImplementation((message: { action: string }) => {
      if (message.action === 'social.debug.status') {
        return Promise.resolve({
          ok: true,
          state: stateWithPlatforms(table),
          debug: { enabled: false },
        });
      }
      return Promise.resolve({ ok: true, state: stateWithPlatforms(table) });
    });
    (browser.tabs.query as unknown as ReturnType<typeof vi.fn>).mockResolvedValue([
      { id: 23, windowId: 1, url: 'https://www.amazon.com/s?k=mug' },
    ]);

    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('tab', { name: '平台' }));

    const amazon = screen.getByTestId('platform-row-amazon');
    expect(within(amazon).getByText('已登录')).toBeInTheDocument();
    expect(within(amazon).queryByText('不可用')).not.toBeInTheDocument();
    const amazonProbe = within(amazon).getByRole('button', { name: '测试当前页' });
    expect(amazonProbe).toBeEnabled();
    expect(amazonProbe).not.toHaveAttribute('title');

    for (const id of ['etsy', 'temu']) {
      const row = screen.getByTestId(`platform-row-${id}`);
      const probe = within(row).getByRole('button', { name: '测试当前页' });
      expect(probe).toBeDisabled();
      expect(probe).toHaveAttribute('title', '请先在当前标签页打开该平台的页面');
    }
  });
});
