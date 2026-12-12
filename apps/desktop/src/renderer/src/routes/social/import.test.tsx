import type { SocialPostsListResult, SocialPostSummary } from '@product-scout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../i18n';
import { SocialPostsPage } from './import';

const { useIpcQueryMock, invokeIpcMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
  invokeIpcMock: vi.fn(),
}));

vi.mock('../../hooks/use-ipc-query', () => ({
  useIpcQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
}));

const POST: SocialPostSummary = {
  id: 'post-1',
  platform: 'tiktok',
  externalId: 'tt-1',
  kind: 'video',
  url: 'https://www.tiktok.com/@example/video/1',
  title: 'Acrylic wall art',
  text: 'A short caption',
  authorHandle: 'example',
  publishedAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-10T00:00:00.000Z',
};

interface QueryState {
  data?: SocialPostsListResult | undefined;
  isLoading?: boolean;
  error?: Error | null;
}

function mockPosts(state: QueryState = {}): { refetch: ReturnType<typeof vi.fn> } {
  const refetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((channel: unknown) => {
    if (channel !== 'social.listPosts') {
      throw new Error(`unexpected channel: ${String(channel)}`);
    }
    return {
      data: 'data' in state ? state.data : { items: [POST], total: 1, warnings: [] },
      isLoading: state.isLoading ?? false,
      error: state.error ?? null,
      refetch,
    };
  });
  return { refetch };
}

function renderPage(locale: 'zh-CN' | 'en' = 'en'): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale={locale}>
      <SocialPostsPage />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
  invokeIpcMock.mockReset();
});

describe('SocialPostsPage', () => {
  it('loads recent posts through social.listPosts', () => {
    mockPosts();

    renderPage();

    expect(useIpcQueryMock).toHaveBeenCalledWith('social.listPosts', { limit: 20 });
    expect(screen.getByRole('heading', { name: 'Recent social posts' })).toBeInTheDocument();
    expect(screen.getByText('Acrylic wall art')).toBeInTheDocument();
    expect(screen.getByText('@example')).toBeInTheDocument();
    expect(screen.getByText('TikTok')).toBeInTheDocument();
    expect(screen.getByText('1 posts')).toBeInTheDocument();
  });

  it('defaults to Chinese copy', () => {
    mockPosts();

    renderPage('zh-CN');

    expect(screen.getByRole('heading', { name: '社媒内容' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '最近的社媒内容', level: 2 })).toBeInTheDocument();
    expect(screen.getByText('共 1 条')).toBeInTheDocument();
  });

  it('renders a list-only page without import controls', () => {
    mockPosts();

    renderPage();

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('NDJSON file path')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start import' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Import result' })).not.toBeInTheDocument();
    expect(invokeIpcMock).not.toHaveBeenCalled();
  });

  it('renders an honest empty feed', () => {
    mockPosts({ data: { items: [], total: 0, warnings: [] } });

    renderPage();

    expect(screen.getByText('No social posts yet')).toBeInTheDocument();
    expect(screen.queryByText('Acrylic wall art')).not.toBeInTheDocument();
  });

  it('shows the feed loading state', () => {
    mockPosts({ data: undefined, isLoading: true });

    renderPage();

    expect(screen.getByText('Loading social posts…')).toBeInTheDocument();
  });

  it('reports a NOT_IMPLEMENTED backend and retries', async () => {
    const user = userEvent.setup();
    const error = Object.assign(new Error('social is not wired'), { code: 'NOT_IMPLEMENTED' });
    const { refetch } = mockPosts({ error });

    renderPage();

    expect(screen.getByText('Social capture is not wired up yet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('displays list warnings without inventing posts', () => {
    mockPosts({
      data: {
        items: [],
        total: 0,
        warnings: [
          'Only the most recent 20 matching posts were read; older posts are not counted.',
        ],
      },
    });

    renderPage();

    expect(screen.getByText('Data caveats')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Only the most recent 20 matching posts were read; older posts are not counted.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('No social posts yet')).toBeInTheDocument();
  });
});
