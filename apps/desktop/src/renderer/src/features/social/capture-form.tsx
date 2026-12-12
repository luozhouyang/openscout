import type {
  SocialCaptureRunSummary,
  SocialCaptureTaskDepth,
  SocialPlatform,
  SocialStartCaptureInput,
  SocialStartCaptureSessionInput,
} from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import { CircleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { useT } from '../../i18n';
import { describeCaptureError } from './capture-errors';
import { useStartCapture, useStartSession } from './use-social-capture';

const PLATFORMS: readonly SocialPlatform[] = [
  'tiktok',
  'pinterest',
  'reddit',
  'instagram',
  'youtube',
  'x',
];

const DEPTHS: readonly SocialCaptureTaskDepth[] = [
  'posts',
  'posts_metrics',
  'posts_metrics_comments',
];

type TargetKind = 'search' | 'url';
type SubjectType = 'keyword' | 'niche' | 'listing';

const SUBJECT_TYPES: readonly SubjectType[] = ['keyword', 'niche', 'listing'];

/** Wire maxima from the design §7.2 and the IPC start contract. */
export const CAP_LIMITS = {
  maxItems: 100,
  maxPages: 5,
  maxDetailPosts: 30,
  maxCommentsPerPost: 100,
  maxComments: 500,
} as const;

type CapField = keyof typeof CAP_LIMITS;
type FieldErrors = Partial<Record<'query' | 'url' | 'subjectId' | CapField, string>>;

interface CapFieldDefinition {
  key: CapField;
  labelKey: string;
  placeholderKey: string;
  hintKey: string;
}

const CAP_FIELDS: readonly CapFieldDefinition[] = [
  {
    key: 'maxItems',
    labelKey: 'social.form.maxItems',
    placeholderKey: 'social.form.maxItems.placeholder',
    hintKey: 'social.form.maxItems.hint',
  },
  {
    key: 'maxPages',
    labelKey: 'social.form.maxPages',
    placeholderKey: 'social.form.maxPages.placeholder',
    hintKey: 'social.form.maxPages.hint',
  },
  {
    key: 'maxDetailPosts',
    labelKey: 'social.form.maxDetailPosts',
    placeholderKey: 'social.form.maxDetailPosts.placeholder',
    hintKey: 'social.form.maxDetailPosts.hint',
  },
  {
    key: 'maxCommentsPerPost',
    labelKey: 'social.form.maxCommentsPerPost',
    placeholderKey: 'social.form.maxCommentsPerPost.placeholder',
    hintKey: 'social.form.maxCommentsPerPost.hint',
  },
  {
    key: 'maxComments',
    labelKey: 'social.form.maxComments',
    placeholderKey: 'social.form.maxComments.placeholder',
    hintKey: 'social.form.maxComments.hint',
  },
];

function emptyCaps(): Record<CapField, string> {
  return {
    maxItems: '',
    maxPages: '',
    maxDetailPosts: '',
    maxCommentsPerPost: '',
    maxComments: '',
  };
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function withoutError(errors: FieldErrors, key: keyof FieldErrors): FieldErrors {
  const next = { ...errors };
  delete next[key];
  return next;
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  if (message === undefined) {
    return null;
  }
  return (
    <p id={id} role="alert" className="text-xs text-destructive">
      {message}
    </p>
  );
}

const selectClassName =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

export interface SocialCaptureFormProps {
  /** Called with the real run summary returned by the backend. */
  onStarted?: (run: SocialCaptureRunSummary) => void;
}

/**
 * Start one user-initiated capture task.
 *
 * Blank caps are omitted from the payload so the service applies its
 * documented defaults; only values the user typed are sent. Validation is
 * local because a malformed task must never leave the renderer.
 */
export function SocialCaptureForm({ onStarted }: SocialCaptureFormProps) {
  const t = useT();
  const { start, starting } = useStartCapture();
  const { startSession, startingSession } = useStartSession();

  const [platform, setPlatform] = useState<SocialPlatform>('tiktok');
  const [targetKind, setTargetKind] = useState<TargetKind>('search');
  const [query, setQuery] = useState('');
  const [url, setUrl] = useState('');
  const [depth, setDepth] = useState<SocialCaptureTaskDepth>('posts');
  const [caps, setCaps] = useState<Record<CapField, string>>(emptyCaps);
  const [subjectType, setSubjectType] = useState<SubjectType>('keyword');
  const [subjectId, setSubjectId] = useState('');

  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);
  const [startedRun, setStartedRun] = useState<SocialCaptureRunSummary | undefined>(undefined);
  const [sessionRequested, setSessionRequested] = useState(false);
  const [sessionError, setSessionError] = useState<string | undefined>(undefined);

  const updateCap = (key: CapField, value: string): void => {
    setCaps((current) => ({ ...current, [key]: value }));
    setErrors((current) => withoutError(current, key));
  };

  // A session needs the same keyword and subject the task form validates, but
  // no target URL or depth: the extension follows the active social tab.
  const trimmedQuery = query.trim();
  const trimmedSubjectId = subjectId.trim();
  const canRequestSession =
    targetKind === 'search' &&
    trimmedQuery.length > 0 &&
    trimmedQuery.length <= 200 &&
    trimmedSubjectId.length > 0 &&
    !startingSession;

  const handleStartSession = async (): Promise<void> => {
    setSessionError(undefined);
    setSessionRequested(false);

    const input: SocialStartCaptureSessionInput = {
      platform,
      query: trimmedQuery,
      subject: { type: subjectType, id: trimmedSubjectId },
    };

    try {
      await startSession(input);
      setSessionRequested(true);
    } catch (error) {
      setSessionError(describeCaptureError(error, t('social.form.sessionError.fallback')));
    }
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitError(undefined);
    setStartedRun(undefined);

    const nextErrors: FieldErrors = {};
    const trimmedQuery = query.trim();
    const trimmedUrl = url.trim();
    const trimmedSubjectId = subjectId.trim();

    if (targetKind === 'search') {
      if (trimmedQuery === '') {
        nextErrors.query = t('social.form.validation.queryRequired');
      } else if (trimmedQuery.length > 200) {
        nextErrors.query = t('social.form.validation.queryTooLong');
      }
    } else if (trimmedUrl === '') {
      nextErrors.url = t('social.form.validation.urlRequired');
    } else if (!isHttpUrl(trimmedUrl)) {
      nextErrors.url = t('social.form.validation.urlInvalid');
    }

    if (trimmedSubjectId === '') {
      nextErrors.subjectId = t('social.form.validation.subjectIdRequired');
    }

    const capValues: Partial<Record<CapField, number>> = {};
    for (const field of CAP_FIELDS) {
      const raw = caps[field.key].trim();
      if (raw === '') {
        continue;
      }
      const value = Number(raw);
      if (
        !/^\d+$/u.test(raw) ||
        !Number.isSafeInteger(value) ||
        value < 1 ||
        value > CAP_LIMITS[field.key]
      ) {
        nextErrors[field.key] = t('social.form.validation.capRange', {
          max: CAP_LIMITS[field.key],
        });
        continue;
      }
      capValues[field.key] = value;
    }

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const target =
      targetKind === 'search'
        ? ({ kind: 'search', query: trimmedQuery } as const)
        : ({ kind: 'url', url: trimmedUrl } as const);

    const input: SocialStartCaptureInput = {
      platform,
      target,
      depth,
      subject: { type: subjectType, id: trimmedSubjectId },
      ...(capValues.maxItems === undefined ? {} : { maxItems: capValues.maxItems }),
      ...(capValues.maxPages === undefined ? {} : { maxPages: capValues.maxPages }),
      ...(capValues.maxDetailPosts === undefined
        ? {}
        : { maxDetailPosts: capValues.maxDetailPosts }),
      ...(capValues.maxCommentsPerPost === undefined
        ? {}
        : { maxCommentsPerPost: capValues.maxCommentsPerPost }),
      ...(capValues.maxComments === undefined ? {} : { maxComments: capValues.maxComments }),
    };

    try {
      const run = await start(input);
      setStartedRun(run);
      onStarted?.(run);
    } catch (error) {
      setSubmitError(describeCaptureError(error, t('social.form.error.fallback')));
    }
  };

  return (
    <section aria-labelledby="social-capture-form-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="social-capture-form-heading" className="text-lg font-semibold">
          {t('social.form.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('social.form.description')}</p>
      </div>

      <Card size="sm">
        <form
          noValidate
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <CardHeader>
            <CardTitle>{t('social.form.cardTitle')}</CardTitle>
            <CardDescription>{t('social.form.cardDescription')}</CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="social-platform">{t('social.form.platform')}</Label>
                <select
                  id="social-platform"
                  className={selectClassName}
                  value={platform}
                  onChange={(event) => setPlatform(event.target.value as SocialPlatform)}
                >
                  {PLATFORMS.map((value) => (
                    <option key={value} value={value}>
                      {t(`social.platform.${value}`)}
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="social-target-kind">{t('social.form.targetKind')}</Label>
                <select
                  id="social-target-kind"
                  className={selectClassName}
                  value={targetKind}
                  onChange={(event) => {
                    setTargetKind(event.target.value as TargetKind);
                    setErrors((current) => withoutError(withoutError(current, 'query'), 'url'));
                  }}
                >
                  <option value="search">{t('social.form.targetKind.search')}</option>
                  <option value="url">{t('social.form.targetKind.url')}</option>
                </select>
              </div>
            </div>

            {targetKind === 'search' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="social-query">{t('social.form.query')}</Label>
                <Input
                  id="social-query"
                  value={query}
                  placeholder={t('social.form.queryPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={errors.query === undefined ? undefined : true}
                  aria-describedby={errors.query === undefined ? undefined : 'social-query-error'}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setErrors((current) => withoutError(current, 'query'));
                  }}
                />
                <FieldError id="social-query-error" message={errors.query} />
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="social-url">{t('social.form.url')}</Label>
                <Input
                  id="social-url"
                  type="url"
                  value={url}
                  placeholder={t('social.form.urlPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={errors.url === undefined ? undefined : true}
                  aria-describedby={errors.url === undefined ? undefined : 'social-url-error'}
                  onChange={(event) => {
                    setUrl(event.target.value);
                    setErrors((current) => withoutError(current, 'url'));
                  }}
                />
                <FieldError id="social-url-error" message={errors.url} />
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="social-depth">{t('social.form.depth')}</Label>
              <select
                id="social-depth"
                className={selectClassName}
                value={depth}
                onChange={(event) => setDepth(event.target.value as SocialCaptureTaskDepth)}
              >
                {DEPTHS.map((value) => (
                  <option key={value} value={value}>
                    {t(`social.form.depth.${value}`)}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">{t('social.form.depthHint')}</p>
            </div>

            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">{t('social.form.advanced')}</legend>
              <p className="text-xs text-muted-foreground">
                {t('social.form.advancedDescription')}
              </p>
              <div className="grid gap-4 sm:grid-cols-2">
                {CAP_FIELDS.map((field) => {
                  const error = errors[field.key];
                  const hintId = `social-${field.key}-hint`;
                  const errorId = `social-${field.key}-error`;
                  return (
                    <div key={field.key} className="flex flex-col gap-1.5">
                      <Label htmlFor={`social-${field.key}`}>{t(field.labelKey)}</Label>
                      <Input
                        id={`social-${field.key}`}
                        inputMode="numeric"
                        min={1}
                        max={CAP_LIMITS[field.key]}
                        step={1}
                        value={caps[field.key]}
                        placeholder={t(field.placeholderKey)}
                        aria-invalid={error === undefined ? undefined : true}
                        aria-describedby={error === undefined ? hintId : `${hintId} ${errorId}`}
                        onChange={(event) => updateCap(field.key, event.target.value)}
                      />
                      <p id={hintId} className="text-xs text-muted-foreground">
                        {t(field.hintKey)}
                      </p>
                      <FieldError id={errorId} message={error} />
                    </div>
                  );
                })}
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">{t('social.form.subject.title')}</legend>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="social-subject-type">{t('social.form.subject.type')}</Label>
                  <select
                    id="social-subject-type"
                    className={selectClassName}
                    value={subjectType}
                    aria-describedby="social-subject-type-reason"
                    onChange={(event) => setSubjectType(event.target.value as SubjectType)}
                  >
                    {SUBJECT_TYPES.map((value) => (
                      <option key={value} value={value}>
                        {t(`social.form.subject.${value}`)}
                      </option>
                    ))}
                    <option value="product" disabled>
                      {t('social.form.subject.product')}
                    </option>
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="social-subject-id">{t('social.form.subject.id')}</Label>
                  <Input
                    id="social-subject-id"
                    value={subjectId}
                    placeholder={t('social.form.subject.idPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    aria-invalid={errors.subjectId === undefined ? undefined : true}
                    aria-describedby={
                      errors.subjectId === undefined
                        ? 'social-subject-id-hint'
                        : 'social-subject-id-hint social-subject-id-error'
                    }
                    onChange={(event) => {
                      setSubjectId(event.target.value);
                      setErrors((current) => withoutError(current, 'subjectId'));
                    }}
                  />
                  <p id="social-subject-id-hint" className="text-xs text-muted-foreground">
                    {t('social.form.subject.idHint')}
                  </p>
                  <FieldError id="social-subject-id-error" message={errors.subjectId} />
                </div>
              </div>
              <p id="social-subject-type-reason" className="text-xs text-muted-foreground">
                {t('social.form.subject.productReason')}
              </p>
            </fieldset>

            <p className="text-xs text-muted-foreground">{t('social.form.extensionHint')}</p>
            <p className="text-xs text-muted-foreground">{t('social.form.sessionHint')}</p>

            {submitError === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('social.form.error.title')}</AlertTitle>
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            )}

            {startedRun === undefined ? null : (
              <p role="status" className="text-sm text-muted-foreground">
                {t('social.form.started', { id: startedRun.id })}
              </p>
            )}

            {sessionError === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('social.form.sessionError.title')}</AlertTitle>
                <AlertDescription>{sessionError}</AlertDescription>
              </Alert>
            )}

            {sessionRequested ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t('social.form.sessionRequested')}
              </p>
            ) : null}
          </CardContent>

          <CardFooter className="mt-4 justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!canRequestSession}
              onClick={() => {
                void handleStartSession();
              }}
            >
              {startingSession ? t('social.form.startingSession') : t('social.form.startSession')}
            </Button>
            <Button type="submit" size="sm" disabled={starting}>
              {starting ? t('social.form.starting') : t('social.form.start')}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </section>
  );
}
