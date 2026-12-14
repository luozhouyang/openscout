import type { SocialCommentSummary, SocialPostSummary } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { CircleAlert, MessageSquare } from 'lucide-react';
import { useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { EvidenceDrawer } from '../evidence/evidence-drawer';
import { describeCaptureError } from './capture-errors';
import { formatSocialDate } from './format';

/** Recent posts shown in the workspace feed. */
export const POST_LIMIT = 20;
/** Comments loaded for the one selected post. */
export const COMMENT_LIMIT = 50;

function queryErrorText(error: Error | null | undefined, fallback: string): string | undefined {
  return error === null || error === undefined ? undefined : describeCaptureError(error, fallback);
}

function CommentRow({
  comment,
  onOpenEvidence,
}: {
  comment: SocialCommentSummary;
  onOpenEvidence: (evidenceId: string) => void;
}) {
  const t = useT();
  const publishedAt = formatSocialDate(comment.publishedAt);
  const collectedAt = formatSocialDate(comment.collectedAt) ?? comment.collectedAt;

  return (
    <li className="rounded-md border border-border bg-background p-2.5">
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
        {publishedAt === undefined ? null : (
          <span>{t('social.posts.publishedAt', { date: publishedAt })}</span>
        )}
        <span>{t('social.posts.comments.collectedAt', { date: collectedAt })}</span>
        {comment.parentId === undefined ? null : (
          <Badge variant="outline">{t('social.posts.comments.reply')}</Badge>
        )}
      </p>

      {comment.evidenceIds.length === 0 ? null : (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-xs text-muted-foreground">
            {t('social.posts.comments.evidence')}
          </span>
          {comment.evidenceIds.map((evidenceId) => (
            <Button
              key={evidenceId}
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs"
              onClick={() => onOpenEvidence(evidenceId)}
            >
              {t('social.posts.comments.evidenceId', { id: evidenceId })}
            </Button>
          ))}
        </div>
      )}
    </li>
  );
}

function PostComments({
  postId,
  onOpenEvidence,
}: {
  postId: string;
  onOpenEvidence: (evidenceId: string) => void;
}) {
  const t = useT();
  const query = useIpcQuery('social.listComments', { postId, limit: COMMENT_LIMIT });
  const comments = query.data?.comments ?? [];
  const truncated = query.data?.truncated ?? false;
  const errorText = queryErrorText(query.error, t('social.posts.comments.errorFallback'));

  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('social.posts.comments.title')}</h3>
        {query.isLoading && query.data !== undefined ? (
          <span className="text-xs text-muted-foreground">
            {t('social.posts.comments.refreshing')}
          </span>
        ) : null}
      </div>

      {query.isLoading && query.data === undefined ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {t('social.posts.comments.loading')}
        </p>
      ) : errorText !== undefined && query.data === undefined ? (
        <div className="mt-2 flex flex-col items-start gap-2">
          <p className="text-sm font-medium">{t('social.posts.comments.error.title')}</p>
          <p className="text-sm text-muted-foreground">{errorText}</p>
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
            <CommentRow key={comment.id} comment={comment} onOpenEvidence={onOpenEvidence} />
          ))}
        </ul>
      )}

      {errorText !== undefined && query.data !== undefined ? (
        <p className="mt-2 text-xs text-destructive">{errorText}</p>
      ) : null}

      {truncated ? (
        <p className="mt-2 text-xs text-muted-foreground">{t('social.posts.comments.truncated')}</p>
      ) : null}
    </div>
  );
}

function PostRow({
  post,
  selected,
  onToggle,
  onOpenEvidence,
}: {
  post: SocialPostSummary;
  selected: boolean;
  onToggle: () => void;
  onOpenEvidence: (evidenceId: string) => void;
}) {
  const t = useT();
  const publishedAt = formatSocialDate(post.publishedAt);
  const lastSeenAt = formatSocialDate(post.lastSeenAt) ?? post.lastSeenAt;
  const commentsPanelId = `social-comments-${post.id}`;

  return (
    <li className="rounded-lg border border-border p-3">
      <button
        type="button"
        className="-m-1 w-[calc(100%+0.5rem)] cursor-pointer rounded-md p-1 text-left transition-colors hover:bg-muted/40 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        aria-expanded={selected}
        aria-controls={commentsPanelId}
        onClick={onToggle}
      >
        <span className="flex flex-wrap items-start justify-between gap-2">
          <span className="min-w-0 font-medium break-words">
            {post.title ?? t('social.posts.untitled')}
          </span>
          <Badge variant="outline">{t(`social.platform.${post.platform}`)}</Badge>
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
          <span>{t('social.posts.lastSeenAt', { date: lastSeenAt })}</span>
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

      {selected ? (
        <div id={commentsPanelId} className="mt-3">
          <PostComments postId={post.id} onOpenEvidence={onOpenEvidence} />
        </div>
      ) : null}
    </li>
  );
}

/**
 * Recent captured posts with per-post comments.
 *
 * Post rows and comment rows are exactly what the IPC calls return; selecting a
 * post is the only action that triggers `social.listComments`. Empty captures
 * stay visibly empty.
 */
export function SocialPostFeed() {
  const t = useT();
  const query = useIpcQuery('social.listPosts', { limit: POST_LIMIT });
  const [selectedPostId, setSelectedPostId] = useState<string | undefined>(undefined);
  const [evidenceId, setEvidenceId] = useState<string | undefined>(undefined);

  const posts = query.data?.items ?? [];
  const total = query.data?.total ?? 0;
  const warnings = query.data?.warnings ?? [];
  const errorText = queryErrorText(query.error, t('social.posts.error.fallback'));

  return (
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
              void query.refetch();
            }}
          >
            {t('social.posts.refresh')}
          </Button>
        </div>
      </div>

      {warnings.length === 0 ? null : (
        <Alert>
          <CircleAlert />
          <AlertTitle>{t('social.posts.warnings')}</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {warnings.map((warning, index) => (
                <li key={`${index}-${warning}`}>{warning}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {errorText !== undefined && query.data !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('social.posts.error.refreshTitle')}</AlertTitle>
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      ) : null}

      {query.isLoading && query.data === undefined ? (
        <LoadingState label={t('social.posts.loading')} rows={2} />
      ) : errorText !== undefined && query.data === undefined ? (
        <EmptyState
          icon={CircleAlert}
          title={t('social.posts.error.title')}
          description={errorText}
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
          title={t('social.posts.empty.title')}
          description={t('social.posts.empty.description')}
        />
      ) : (
        <ul className="flex flex-col gap-2">
          {posts.map((post) => (
            <PostRow
              key={post.id}
              post={post}
              selected={selectedPostId === post.id}
              onToggle={() =>
                setSelectedPostId((current) => (current === post.id ? undefined : post.id))
              }
              onOpenEvidence={setEvidenceId}
            />
          ))}
        </ul>
      )}

      <EvidenceDrawer
        open={evidenceId !== undefined}
        evidenceId={evidenceId}
        onOpenChange={(open) => {
          if (!open) {
            setEvidenceId(undefined);
          }
        }}
      />
    </section>
  );
}
