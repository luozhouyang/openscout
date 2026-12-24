import '@testing-library/jest-dom/vitest';

import type { SocialCommentSummary, SocialPostSummary } from '@openscout/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import {
  ProductSocialPanel,
  PRODUCT_SOCIAL_COMMENT_LIMIT,
  PRODUCT_SOCIAL_POST_LIMIT,
} from '../../../src/features/products/product-social-panel';

const { useIpcQueryMock } = vi.hoisted(() => ({ useIpcQueryMock: vi.fn() }));
vi.mock('../../../src/hooks/use-binding-query', () => ({
  useBindingQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

const POST: SocialPostSummary = {
  id: 'post-1',
  platformId: 'reddit',
  externalId: 'reddit-1',
  kind: 'post',
  url: 'https://www.reddit.com/r/example/comments/1',
  title: 'Acrylic wall art',
  text: 'A short caption',
  authorHandle: 'example',
  publishedAt: '2026-12-01T00:00:00.000Z',
  lastSeenAt: '2026-12-10T00:00:00.000Z',
};

const COMMENT: SocialCommentSummary = {
  id: 'comment-1',
  postId: 'post-1',
  platformId: 'reddit',
  externalId: 'comment-ext-1',
  text: 'The handle broke after a week.',
  authorHandle: 'buyer',
  publishedAt: '2026-12-02T00:00:00.000Z',
  collectedAt: '2026-12-10T00:00:00.000Z',
  evidenceIds: [],
};

interface PanelState {
  posts?: { items: SocialPostSummary[]; total: number; warnings: string[] } | undefined;
  postsLoading?: boolean;
  postsError?: Error | null;
  comments?: { comments: SocialCommentSummary[]; truncated: boolean } | undefined;
  commentsLoading?: boolean;
  commentsError?: Error | null;
}

function mockPanel(state: PanelState = {}): void {
  useIpcQueryMock.mockImplementation((queryKey: readonly unknown[]) => {
    const channel = [queryKey[0], queryKey[1]].join('.');
    if (channel === 'social.listPosts') {
      return {
        data: 'posts' in state ? state.posts : { items: [POST], total: 1, warnings: [] },
        isLoading: state.postsLoading === true,
        error: state.postsError ?? null,
        refetch: vi.fn(),
      };
    }
    if (channel === 'social.listComments') {
      return {
        data: 'comments' in state ? state.comments : { comments: [COMMENT], truncated: false },
        isLoading: state.commentsLoading === true,
        error: state.commentsError ?? null,
        refetch: vi.fn(),
      };
    }
    throw new Error(`unexpected channel: ${String(channel)}`);
  });
}

function renderPanel(): ReturnType<typeof render> {
  return render(
    <I18nProvider initialLocale="en">
      <ProductSocialPanel productId="p1" />
    </I18nProvider>,
  );
}

beforeEach(() => {
  useIpcQueryMock.mockReset();
});

describe('ProductSocialPanel', () => {
  it('requests only posts linked to the product and renders the persisted rows', () => {
    mockPanel();

    renderPanel();

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['social', 'listPosts', { productId: 'p1', limit: PRODUCT_SOCIAL_POST_LIMIT }],
      expect.any(Function),
    );
    expect(useIpcQueryMock).not.toHaveBeenCalledWith(
      ['social', 'listComments', expect.anything()],
      expect.any(Function),
    );
    expect(screen.getByRole('heading', { name: 'Recent social posts' })).toBeInTheDocument();
    expect(screen.getByText('Acrylic wall art')).toBeInTheDocument();
    expect(screen.getByText('Reddit')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open post' })).toHaveAttribute('href', POST.url);
  });

  it('shows an honest empty state when the product has no linked posts', () => {
    mockPanel({ posts: { items: [], total: 0, warnings: [] } });

    renderPanel();

    expect(screen.getByText('No social posts linked to this product yet')).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('loads comments through social.listComments only after a post is expanded', async () => {
    const user = userEvent.setup();
    mockPanel();

    renderPanel();
    expect(useIpcQueryMock).not.toHaveBeenCalledWith(
      ['social', 'listComments', expect.anything()],
      expect.any(Function),
    );

    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));

    expect(useIpcQueryMock).toHaveBeenCalledWith(
      ['social', 'listComments', { postId: 'post-1', limit: PRODUCT_SOCIAL_COMMENT_LIMIT }],
      expect.any(Function),
    );
    expect(await screen.findByText('The handle broke after a week.')).toBeInTheDocument();
    expect(screen.getByText('@buyer')).toBeInTheDocument();
  });

  it('keeps an empty comment list empty instead of inventing rows', async () => {
    const user = userEvent.setup();
    mockPanel({ comments: { comments: [], truncated: false } });

    renderPanel();
    await user.click(screen.getByRole('button', { name: /Acrylic wall art/ }));

    expect(await screen.findByText('No comments captured for this post.')).toBeInTheDocument();
  });

  it('surfaces a load failure and offers a retry', () => {
    mockPanel({ posts: undefined, postsError: new Error('offline') });

    renderPanel();

    expect(screen.getByText('Could not load social posts')).toBeInTheDocument();
    expect(screen.getByText('offline')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
