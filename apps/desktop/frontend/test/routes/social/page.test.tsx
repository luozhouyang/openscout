import '@testing-library/jest-dom/vitest';

import type { SocialCaptureRunSummary, SocialPostSummary } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { chooseOption } from '../../../src/test-support/select';
import { SocialCapturePage } from '../../../src/routes/social/page';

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

const RUN: SocialCaptureRunSummary = {
  id: 'run-1',
  platformId: 'reddit',
  mode: 'task',
  status: 'pending',
  subject: { type: 'keyword', id: 'keyword-1' },
  postCount: 0,
  commentCount: 0,
  errorCount: 0,
  warnings: [],
  errors: [],
  createdAt: '2026-12-12T00:00:00.000Z',
};

const POST: SocialPostSummary = {
  id: 'post-1',
  platformId: 'tiktok',
  externalId: 'tt-1',
  kind: 'video',
  url: 'https://www.tiktok.com/@example/video/1',
  title: 'Acrylic wall art',
  authorHandle: 'example',
  publishedAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-10T00:00:00.000Z',
};

function mockQueries(): {
  runsRefetch: ReturnType<typeof vi.fn>;
  postsRefetch: ReturnType<typeof vi.fn>;
} {
  const runsRefetch = vi.fn().mockResolvedValue(undefined);
  const postsRefetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((queryKey: unknown) => {
    const key = queryKey as unknown[];
    const channel = `${String(key[0])}.${String(key[1])}`;
    if (channel === 'social.listCaptures') {
      return {
        data: { runs: [], truncated: false },
        isLoading: false,
        error: null,
        refetch: runsRefetch,
      };
    }
    if (channel === 'social.listPosts') {
      return {
        data: { items: [POST], total: 1, warnings: [] },
        isLoading: false,
        error: null,
        refetch: postsRefetch,
      };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
  return { runsRefetch, postsRefetch };
}

function renderPage(locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <SocialCapturePage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  useIpcEventMock.mockReset();
  invokeBindingMock.mockReset();
});

describe('SocialCapturePage', () => {
  it('starts a capture with the selected platform, depth and subject', async () => {
    const user = userEvent.setup();
    mockQueries();
    invokeBindingMock.mockResolvedValue(RUN);

    renderPage();

    await chooseOption(user, screen.getByLabelText('Platform'), 'Reddit');
    await chooseOption(user, screen.getByLabelText('Capture depth'), 'Posts + metrics');
    await user.type(screen.getByLabelText('Search keyword'), 'ceramic mug');
    await user.type(screen.getByLabelText('Subject ID'), 'keyword-1');
    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    await waitFor(() => {
      expect(invokeBindingMock).toHaveBeenCalledTimes(1);
    });
    expect(invokeBindingMock).toHaveBeenCalledWith('SocialService.StartCapture', {
      platform: 'reddit',
      target: { kind: 'search', query: 'ceramic mug' },
      depth: 'posts_metrics',
      subject: { type: 'keyword', id: 'keyword-1' },
    });
  });

  it('shows inline validation errors and never sends an invalid task', async () => {
    const user = userEvent.setup();
    mockQueries();
    invokeBindingMock.mockResolvedValue(RUN);

    renderPage();

    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    expect(screen.getByText('Enter a keyword to search.')).toBeInTheDocument();
    expect(screen.getByText('Enter a subject ID.')).toBeInTheDocument();
    expect(invokeBindingMock).not.toHaveBeenCalled();

    await chooseOption(user, screen.getByLabelText('Target type'), 'Specific URL');
    await user.type(screen.getByLabelText('Page URL'), 'not-a-url');
    await user.type(screen.getByLabelText('Subject ID'), 'listing-1');
    await user.click(screen.getByRole('button', { name: 'Start capture' }));

    expect(screen.getByText('Enter a valid http(s) URL.')).toBeInTheDocument();
    expect(invokeBindingMock).not.toHaveBeenCalled();
  });

  it('renders the Chinese workspace copy by default', () => {
    mockQueries();

    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '社媒采集' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '发起采集' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '采集批次' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '最近的社媒内容' })).toBeInTheDocument();
  });

  it('does not render the removed NDJSON import controls', () => {
    mockQueries();

    renderPage();

    expect(screen.queryByLabelText('NDJSON file path')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start import' })).not.toBeInTheDocument();
    expect(screen.getByText('Acrylic wall art')).toBeInTheDocument();
  });
});
