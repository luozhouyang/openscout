import '@testing-library/jest-dom/vitest';

import type {
  SocialCommentSummary,
  SocialPostsListResult,
  SocialPostSummary,
} from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { SocialPostFeed } from '../../../src/features/social/post-feed';

const { useIpcQueryMock } = vi.hoisted(() => ({
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/bindings', async () => {
  const { createBindingsMock } = await import('../../../src/test-support/bindings-mock');
  return createBindingsMock(() => undefined);
});

const POST: SocialPostSummary = {
  id: 'post-1',
  platformId: 'tiktok',
  externalId: 'tt-1',
  kind: 'video',
  url: 'https://www.tiktok.com/@example/video/1',
  title: 'Acrylic wall art',
  text: 'A short caption',
  authorHandle: 'example',
  publishedAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-10T00:00:00.000Z',
};

const COMMENT: SocialCommentSummary = {
  id: 'comment-1',
  postId: 'post-1',
  platformId: 'tiktok',
  externalId: 'comment-ext-1',
  text: 'The handle broke after a week.',
  authorHandle: 'buyer',
  publishedAt: '2026-12-02T00:00:00.000Z',
  collectedAt: '2026-12-10T00:00:00.000Z',
  evidenceIds: ['ev-1', 'ev-2'],
};

interface CommentsResult {
  comments: SocialCommentSummary[];
  truncated: boolean;
}

interface FeedState {
  posts?: SocialPostsListResult | undefined;
  postsLoading?: boolean;
  postsError?: Error | null;
  comments?: CommentsResult | undefined;
  commentsLoading?: boolean;
  commentsError?: Error | null;
}

function mockFeed(state: FeedState = {}): {
  postsRefetch: ReturnType<typeof vi.fn>;
  commentsRefetch: ReturnType<typeof vi.fn>;
} {
  const postsRefetch = vi.fn().mockResolvedValue(undefined);
  const commentsRefetch = vi.fn().mockResolvedValue(undefined);
  useIpcQueryMock.mockImplementation((queryKey: unknown) => {
    const key = queryKey as unknown[];
    const channel = `${String(key[0])}.${String(key[1])}`;
    const input = key[2] as { evidenceId?: string } | undefined;
    if (channel === 'evidence.get') {
      return {
        data: {
          id: input?.evidenceId ?? 'ev-1',
          sourceType: 'social',
          collectedAt: '2026-12-10T00:00:00.000Z',
          metadata: {},
        },
        isLoading: false,
        error: null,
      };
    }
    if (channel === 'social.listPosts') {
      return {
        data: 'posts' in state ? state.posts : { items: [POST], total: 1, warnings: [] },
        isLoading: state.postsLoading === true,
        error: state.postsError ?? null,
        refetch: postsRefetch,
      };
    }
    if (channel === 'social.listComments') {
      return {
        data: 'comments' in state ? state.comments : { comments: [COMMENT], truncated: false },
        isLoading: state.commentsLoading === true,
        error: state.commentsError ?? null,
        refetch: commentsRefetch,
      };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
  return { postsRefetch, commentsRefetch };
}

function renderFeed(): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <SocialPostFeed />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
});

describe('SocialPostFeed', () => {
  it('loads comments for the clicked post only', async () => {
    const user = userEvent.setup();
    mockFeed();

    renderFeed();
    expect(
      useIpcQueryMock.mock.calls.some(
        ([key]) => Array.isArray(key) && key[0] === 'social' && key[1] === 'listComments',
      ),
    ).toBe(false);

    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['social', 'listComments', { postId: 'post-1', limit: 50 }],
      expect.any(Function),
    );
    expect(await screen.findByText('The handle broke after a week.')).toBeInTheDocument();
    expect(screen.getByText('@buyer')).toBeInTheDocument();
    const evidenceButtons = screen.getAllByRole('button', { name: 'Evidence' });
    expect(evidenceButtons).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Evidence ev-1' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Evidence ev-2' })).not.toBeInTheDocument();

    await user.click(evidenceButtons[0]!);
    expect(await screen.findByRole('heading', { name: 'Evidence' })).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Evidence list' })).toBeInTheDocument();
    expect(screen.getAllByText('ev-1').length).toBeGreaterThan(0);
    expect(screen.getByText('ev-2')).toBeInTheDocument();
    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['evidence', 'get', { evidenceId: 'ev-1' }],
      expect.any(Function),
    );
  });

  it('renders an honest empty comment state', async () => {
    const user = userEvent.setup();
    mockFeed({ comments: { comments: [], truncated: false } });

    renderFeed();
    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));

    expect(await screen.findByText('No comments captured for this post.')).toBeInTheDocument();
  });

  it('renders the comment loading state', async () => {
    const user = userEvent.setup();
    mockFeed({ comments: undefined, commentsLoading: true });

    renderFeed();
    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));

    expect(screen.getByText('Loading comments…')).toBeInTheDocument();
  });

  it('reports a comment error and retries', async () => {
    const user = userEvent.setup();
    const error = Object.assign(new Error('comments unavailable'), {
      code: 'INTERNAL_ERROR',
    });
    const { commentsRefetch } = mockFeed({ comments: undefined, commentsError: error });

    renderFeed();
    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));

    expect(await screen.findByText('Could not load comments')).toBeInTheDocument();
    expect(screen.getByText('INTERNAL_ERROR: comments unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    expect(commentsRefetch).toHaveBeenCalledTimes(1);
  });

  it('renders the empty feed without fabricating rows', () => {
    mockFeed({ posts: { items: [], total: 0, warnings: [] } });

    renderFeed();

    expect(screen.getByText('No social posts yet')).toBeInTheDocument();
    expect(screen.queryByText('Acrylic wall art')).not.toBeInTheDocument();
    expect(
      useIpcQueryMock.mock.calls.some(
        ([key]) => Array.isArray(key) && key[0] === 'social' && key[1] === 'listComments',
      ),
    ).toBe(false);
  });

  it('renders post loading and error states with retry', async () => {
    const user = userEvent.setup();
    mockFeed({ posts: undefined, postsLoading: true });
    const loading = renderFeed();
    expect(screen.getByText('Loading social posts…')).toBeInTheDocument();
    loading.unmount();

    const error = Object.assign(new Error('posts unavailable'), { code: 'INTERNAL_ERROR' });
    const { postsRefetch } = mockFeed({ posts: undefined, postsError: error });
    renderFeed();
    expect(screen.getByText('Could not load social posts')).toBeInTheDocument();
    expect(screen.getByText('INTERNAL_ERROR: posts unavailable')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(postsRefetch).toHaveBeenCalledTimes(1);
    });
  });

  it('shows list warnings and the comment truncation note', async () => {
    const user = userEvent.setup();
    mockFeed({
      posts: {
        items: [POST],
        total: 1,
        warnings: ['Only the most recent 20 matching posts were read.'],
      },
      comments: { comments: [COMMENT], truncated: true },
    });

    renderFeed();
    expect(screen.getByText('Data caveats')).toBeInTheDocument();
    expect(
      screen.getByText('Only the most recent 20 matching posts were read.'),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));
    expect(await screen.findByText('Only the most recent comments are shown.')).toBeInTheDocument();
  });
});
