import type { SocialCommentSummary, SocialPostSummary } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { MessageSquare } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { SocialService } from '../../lib/bindings';
import { useT } from '../../i18n';
import { formatSocialDate } from '../social/format';

/** Posts requested for one product's feed. */
export const PRODUCT_SOCIAL_POST_LIMIT = 50;
/** Comments loaded for the one expanded post. */
export const PRODUCT_SOCIAL_COMMENT_LIMIT = 50;

function Comments({ postId }: { postId: string }) {
  const t = useT();
  const input = { postId, limit: PRODUCT_SOCIAL_COMMENT_LIMIT };
  const query = useBindingQuery(['social', 'listComments', input], () =>
    SocialService.ListComments(input),
  );
  const comments = (query.data?.comments ?? []) as unknown as SocialCommentSummary[];

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3">
      <h3 className="text-sm font-medium">{t('social.posts.comments.title')}</h3>

      {query.isLoading && query.data === undefined ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {t('social.posts.comments.loading')}
        </p>
      ) : query.error !== null && query.error !== undefined && query.data === undefined ? (
        <div className="mt-2 flex flex-col items-start gap-2">
          <p className="text-sm font-medium">{t('social.posts.comments.error.title')}</p>
          <p className="text-sm text-muted-foreground">
            {t('social.posts.comments.errorFallback')}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void query.refetch();
            }}
          >
            {t('social.posts.comments.retry')}
          </Button>
        </div>
      ) : comments.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">{t('social.posts.comments.empty')}</p>
      ) : (
        <ul className="mt-2 flex flex-col gap-2">
          {comments.map((comment) => (
            <li key={comment.id} className="rounded-md border border-border bg-background p-2.5">
              {comment.text === undefined ? (
                <p className="text-sm text-muted-foreground italic">
                  {t('social.posts.comments.missingText')}
                </p>
              ) : (
                <p className="text-sm break-words whitespace-pre-wrap">{comment.text}</p>
              )}
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {comment.authorHandle === undefined ? null : (
                  <span className="font-mono">@{comment.authorHandle}</span>
                )}
                {comment.publishedAt === undefined ? null : (
                  <span>
                    {t('social.posts.publishedAt', {
                      date: formatSocialDate(comment.publishedAt) ?? comment.publishedAt,
                    })}
                  </span>
                )}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PostRow({ post }: { post: SocialPostSummary }) {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const publishedAt = formatSocialDate(post.publishedAt);
  const commentsPanelId = `product-social-comments-${post.id}`;

  return (
    <li className="rounded-lg border border-border p-3">
      <button
        type="button"
        className="-m-1 w-[calc(100%+0.5rem)] cursor-pointer rounded-md p-1 text-left transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        aria-expanded={expanded}
        aria-controls={commentsPanelId}
        onClick={() => {
          setExpanded((current) => !current);
        }}
      >
        <span className="flex flex-wrap items-start justify-between gap-2">
          <span className="min-w-0 font-medium break-words">
            {post.title ?? t('social.posts.untitled')}
          </span>
          <Badge variant="outline">{t(`social.platform.${post.platformId}`)}</Badge>
        </span>
        {post.text === undefined ? null : (
          <span className="mt-1 line-clamp-2 block text-sm text-muted-foreground">{post.text}</span>
        )}
        <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {post.authorHandle === undefined ? null : (
            <span className="font-mono">@{post.authorHandle}</span>
          )}
          {publishedAt === undefined ? null : (
            <span>{t('social.posts.publishedAt', { date: publishedAt })}</span>
          )}
          <span>
            {t('social.posts.lastSeenAt', {
              date: formatSocialDate(post.lastSeenAt) ?? post.lastSeenAt,
            })}
          </span>
          <span>{t('social.posts.viewComments')}</span>
        </span>
      </button>

      <div className="mt-1">
        <a
          className="text-xs break-all underline-offset-3 hover:underline"
          href={post.url}
          target="_blank"
          rel="noreferrer"
        >
          {t('social.posts.open')}
        </a>
      </div>

      {expanded ? (
        <div id={commentsPanelId} className="mt-3">
          <Comments postId={post.id} />
        </div>
      ) : null}
    </li>
  );
}

export interface ProductSocialPanelProps {
  productId: string;
}

/**
 * Social posts linked to one product's listings.
 *
 * The rows come from `social.listPosts` with a `productId` filter; an empty
 * product stays visibly empty and no post or metric is inferred from titles.
 */
export function ProductSocialPanel({ productId }: ProductSocialPanelProps) {
  const t = useT();
  const input = { productId, limit: PRODUCT_SOCIAL_POST_LIMIT };
  const query = useBindingQuery(['social', 'listPosts', input], () =>
    SocialService.ListPosts(input),
  );
  const posts = (query.data?.items ?? []) as unknown as SocialPostSummary[];

  return (
    <section aria-labelledby="product-social-heading" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="product-social-heading" className="text-base font-medium text-foreground">
            {t('social.posts.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('products.detail.social.description')}</p>
        </div>
        {posts.length === 0 ? null : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void query.refetch();
            }}
          >
            {t('social.posts.refresh')}
          </Button>
        )}
      </div>

      {query.isLoading && query.data === undefined ? (
        <LoadingState label={t('social.posts.loading')} rows={2} />
      ) : query.error !== null && query.error !== undefined && query.data === undefined ? (
        <EmptyState
          title={t('social.posts.error.title')}
          description={query.error.message}
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('social.posts.retry')}
            </Button>
          }
        />
      ) : posts.length === 0 ? (
        <EmptyState
          icon={MessageSquare}
          title={t('products.detail.social.empty')}
          description={t('social.posts.empty.description')}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {posts.map((post) => (
            <PostRow key={post.id} post={post} />
          ))}
        </ul>
      )}
    </section>
  );
}
