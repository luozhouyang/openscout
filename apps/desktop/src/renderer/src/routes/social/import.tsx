import type {
  SocialImportResult,
  SocialPostSummary,
  SocialSignalSubjectType,
} from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import { CircleAlert, CircleCheck, MessageSquare } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useIpcQuery } from '../../hooks/use-ipc-query';
import { useT } from '../../i18n';
import { invokeIpc, isIpcClientError } from '../../lib/ipc';

/** Subject types a user can link an import to. */
const SUBJECT_TYPES: readonly SocialSignalSubjectType[] = [
  'listing',
  'product',
  'niche',
  'keyword',
  'opportunity',
  'category',
];

/** Recent posts shown under the import form. */
const RECENT_POSTS_LIMIT = 20;

/** Result warnings/errors rendered before truncating to a "more" line. */
const MAX_RESULT_LINES = 10;

const STATUS_LABEL_KEYS: Readonly<Record<SocialImportResult['status'], string>> = {
  pending: 'social.result.status.pending',
  running: 'social.result.status.running',
  completed: 'social.result.status.completed',
  partial: 'social.result.status.partial',
  failed: 'social.result.status.failed',
};

const STATUS_DESCRIPTION_KEYS: Readonly<Record<SocialImportResult['status'], string>> = {
  pending: 'social.result.description.pending',
  running: 'social.result.description.running',
  completed: 'social.result.description.completed',
  partial: 'social.result.description.partial',
  failed: 'social.result.description.failed',
};

interface ImportError {
  code?: string;
  message: string;
}

type Translator = ReturnType<typeof useT>;

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function errorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && code.length > 0 ? code : undefined;
}

function toImportError(error: unknown, t: Translator): ImportError {
  const rawMessage =
    isIpcClientError(error) || error instanceof Error
      ? error.message
      : t('social.importError.fallback');
  const message = redactFailureReason(rawMessage) ?? t('social.importError.fallback');
  const code = errorCode(error);
  return { ...(code === undefined ? {} : { code }), message };
}

function isNotImplemented(error: Error | null | undefined): boolean {
  return errorCode(error) === 'NOT_IMPLEMENTED';
}

function platformLabel(t: Translator, post: SocialPostSummary): string {
  return t(`social.platform.${post.platform}`);
}

interface ResultLinesProps {
  heading: string;
  lines: readonly string[];
  destructive: boolean;
  moreLabel: (count: number) => string;
}

function ResultLines({ heading, lines, destructive, moreLabel }: ResultLinesProps) {
  if (lines.length === 0) {
    return null;
  }
  const visible = lines.slice(0, MAX_RESULT_LINES);
  const hidden = lines.length - visible.length;
  return (
    <div className="mt-3">
      <p className={`text-xs font-medium ${destructive ? 'text-destructive' : 'text-foreground'}`}>
        {heading}
      </p>
      <ul className="mt-1 list-disc space-y-1 pl-5 text-xs break-words">
        {visible.map((line, index) => (
          <li key={`${index}-${line}`}>{line}</li>
        ))}
      </ul>
      {hidden > 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">{moreLabel(hidden)}</p>
      ) : null}
    </div>
  );
}

/**
 * Social import page.
 *
 * The user pastes the path of a Zeeschuimer NDJSON export, optionally links it
 * to a subject, and the main process performs the import. The page never
 * fabricates posts: the feed below renders exactly what `social.listPosts`
 * returns, with an explicit empty state when nothing has been imported yet.
 */
export function SocialImportPage() {
  const t = useT();
  const [filePath, setFilePath] = useState('');
  const [subjectType, setSubjectType] = useState<SocialSignalSubjectType | ''>('');
  const [subjectId, setSubjectId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [result, setResult] = useState<SocialImportResult | undefined>(undefined);
  const [importError, setImportError] = useState<ImportError | undefined>(undefined);

  const postsQuery = useIpcQuery('social.listPosts', { limit: RECENT_POSTS_LIMIT });
  const posts = postsQuery.data?.items ?? [];
  const total = postsQuery.data?.total ?? 0;
  const postWarnings = postsQuery.data?.warnings ?? [];

  const handleSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const trimmedPath = filePath.trim();
    const trimmedSubjectId = subjectId.trim();

    if (trimmedPath.length === 0) {
      setFormError(t('social.form.errors.filePathRequired'));
      return;
    }
    if ((subjectType === '') !== (trimmedSubjectId.length === 0)) {
      setFormError(t('social.form.errors.subjectIncomplete'));
      return;
    }

    setFormError(undefined);
    setImportError(undefined);
    setResult(undefined);
    setSubmitting(true);
    void (async () => {
      try {
        const imported = await invokeIpc('social.importExport', {
          filePath: trimmedPath,
          ...(subjectType === '' ? {} : { subject: { type: subjectType, id: trimmedSubjectId } }),
        });
        setResult(imported);
        try {
          await postsQuery.refetch();
        } catch {
          // The import succeeded; the feed reports its own load failure.
        }
      } catch (caught) {
        setImportError(toImportError(caught, t));
      } finally {
        setSubmitting(false);
      }
    })();
  };

  return (
    <PageShell>
      <PageHeader title={t('social.title')} description={t('social.description')} />

      <form className="flex flex-col gap-4" onSubmit={handleSubmit} aria-label={t('social.title')}>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="social-file-path">{t('social.form.filePath')}</Label>
          <Input
            id="social-file-path"
            value={filePath}
            placeholder={t('social.form.filePathPlaceholder')}
            disabled={submitting}
            onChange={(event) => {
              setFilePath(event.target.value);
              setFormError(undefined);
            }}
          />
          <p className="text-xs text-muted-foreground">{t('social.form.hint')}</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="social-subject-type">{t('social.form.subjectType')}</Label>
            <select
              id="social-subject-type"
              value={subjectType}
              disabled={submitting}
              className="h-8 rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
              onChange={(event) => {
                const value = event.target.value as SocialSignalSubjectType | '';
                setSubjectType(value);
                if (value === '') {
                  setSubjectId('');
                }
                setFormError(undefined);
              }}
            >
              <option value="">{t('social.form.subjectNone')}</option>
              {SUBJECT_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`social.subject.${type}`)}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="social-subject-id">{t('social.form.subjectId')}</Label>
            <Input
              id="social-subject-id"
              value={subjectId}
              placeholder={t('social.form.subjectIdPlaceholder')}
              disabled={submitting || subjectType === ''}
              onChange={(event) => {
                setSubjectId(event.target.value);
                setFormError(undefined);
              }}
            />
          </div>
        </div>

        {formError === undefined ? null : (
          <p className="text-sm text-destructive" role="alert">
            {formError}
          </p>
        )}

        <div>
          <Button type="submit" disabled={submitting}>
            {submitting ? t('social.form.importing') : t('social.form.import')}
          </Button>
        </div>
      </form>

      {importError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{importError.code ?? t('social.importError.title')}</AlertTitle>
          <AlertDescription>{importError.message}</AlertDescription>
        </Alert>
      )}

      {result === undefined ? null : (
        <section aria-labelledby="social-result-heading" className="flex flex-col gap-3">
          <h2 id="social-result-heading" className="text-lg font-semibold">
            {t('social.result.title')}
          </h2>
          <Alert variant={result.status === 'failed' ? 'destructive' : 'default'}>
            {result.status === 'failed' ? <CircleAlert /> : <CircleCheck />}
            <AlertTitle>
              {t('social.result.statusTitle', { status: t(STATUS_LABEL_KEYS[result.status]) })}
            </AlertTitle>
            <AlertDescription>
              <p>{t(STATUS_DESCRIPTION_KEYS[result.status])}</p>
              <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-5">
                <div className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">
                    {t('social.result.metric.records')}
                  </dt>
                  <dd className="tabular-nums">{result.recordCount}</dd>
                </div>
                <div className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">
                    {t('social.result.metric.imported')}
                  </dt>
                  <dd className="tabular-nums">{result.importedCount}</dd>
                </div>
                <div className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">
                    {t('social.result.metric.updated')}
                  </dt>
                  <dd className="tabular-nums">{result.updatedCount}</dd>
                </div>
                <div className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">
                    {t('social.result.metric.skipped')}
                  </dt>
                  <dd className="tabular-nums">{result.skippedCount}</dd>
                </div>
                <div className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">
                    {t('social.result.metric.errors')}
                  </dt>
                  <dd className="tabular-nums">{result.errorCount}</dd>
                </div>
              </dl>
              <p className="mt-3 text-xs">
                {t('social.result.runId')}: <span className="font-mono">{result.runId}</span>
                {' · '}
                {t('social.result.importedPosts', { count: result.postIds.length })}
              </p>
              <ResultLines
                heading={t('social.result.warnings')}
                lines={result.warnings}
                destructive={false}
                moreLabel={(count) => t('social.result.more', { count })}
              />
              <ResultLines
                heading={t('social.result.errors')}
                lines={result.errors.map((error) =>
                  error.line === undefined
                    ? `${error.code}: ${error.message}`
                    : `L${error.line} ${error.code}: ${error.message}`,
                )}
                destructive
                moreLabel={(count) => t('social.result.more', { count })}
              />
            </AlertDescription>
          </Alert>
        </section>
      )}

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
