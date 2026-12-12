import type { SocialPostSummary } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { CircleAlert, MessageSquare } from 'lucide-react';

import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';

/** Recent posts shown on the page. */
const RECENT_POSTS_LIMIT = 20;

type Translator = ReturnType<typeof useT>;

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

function isNotImplemented(error: Error | null | undefined): boolean {
  return errorCode(error) === 'NOT_IMPLEMENTED';
}

function platformLabel(t: Translator, post: SocialPostSummary): string {
  return t(`social.platform.${post.platform}`);
}

/**
 * Social posts page.
 *
 * The page never fabricates posts: it renders exactly what `social.listPosts`
 * returns, with an explicit empty state until the extension has captured
 * something. Capture controls ship with Plan C.
 */
export function SocialPostsPage() {
  const t = useT();

  const postsQuery = useIpcQuery('social.listPosts', { limit: RECENT_POSTS_LIMIT });
  const posts = postsQuery.data?.items ?? [];
  const total = postsQuery.data?.total ?? 0;
  const postWarnings = postsQuery.data?.warnings ?? [];

  return (
    <PageShell>
      <PageHeader title={t('social.title')} description={t('social.description')} />

      <section aria-labelledby="social-posts-heading" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-1">
            <h2 id="social-posts-heading" className="text-lg font-semibold">
              {t('social.posts.title')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('social.posts.description')}</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">
              {t('social.posts.count', { count: total })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void postsQuery.refetch();
              }}
            >
              {t('social.posts.refresh')}
            </Button>
          </div>
        </div>

        {postWarnings.length === 0 ? null : (
          <Alert>
            <CircleAlert />
            <AlertTitle>{t('social.posts.warnings')}</AlertTitle>
            <AlertDescription>
              <ul className="list-disc space-y-1 pl-5 text-xs">
                {postWarnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}

        {postsQuery.isLoading && postsQuery.data === undefined ? (
          <EmptyState title={t('social.posts.loading')} />
        ) : postsQuery.error !== null && postsQuery.error !== undefined ? (
          <EmptyState
            icon={CircleAlert}
            title={
              isNotImplemented(postsQuery.error)
                ? t('social.posts.error.notImplemented')
                : t('social.posts.error.title')
            }
            description={
              redactFailureReason(postsQuery.error.message) ?? t('social.posts.error.fallback')
            }
            action={
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void postsQuery.refetch();
                }}
              >
                {t('social.posts.retry')}
              </Button>
            }
          />
        ) : posts.length === 0 ? (
          <EmptyState
            icon={MessageSquare}
            title={t('social.posts.empty.title')}
            description={t('social.posts.empty.description')}
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {posts.map((post) => (
              <li key={post.id} className="rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <a
                    className="min-w-0 font-medium break-words underline-offset-3 hover:underline"
                    href={post.url}
                    target="_blank"
                    rel="noreferrer"
                    title={post.title ?? post.url}
                  >
                    {post.title ?? t('social.posts.untitled')}
                  </a>
                  <Badge variant="outline">{platformLabel(t, post)}</Badge>
                </div>
                {post.text === undefined ? null : (
                  <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{post.text}</p>
                )}
                <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                  {post.authorHandle === undefined ? null : (
                    <span className="font-mono">@{post.authorHandle}</span>
                  )}
                  {post.publishedAt === undefined ? null : (
                    <span>
                      {t('social.posts.publishedAt', { date: formatDate(post.publishedAt) })}
                    </span>
                  )}
                  <span>{t('social.posts.lastSeenAt', { date: formatDate(post.lastSeenAt) })}</span>
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </PageShell>
  );
}
