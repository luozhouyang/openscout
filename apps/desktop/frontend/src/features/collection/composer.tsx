import { ResearchService, SocialService } from '../../lib/bindings';
import {
  platformForCollectUrl,
  type ResearchTaskInput,
  type SocialCaptureTaskDepth,
  type SocialPlatform,
  type SocialStartCaptureInput,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@openscout/ui/components/collapsible';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { ChevronDown, CircleAlert } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { SelectField } from '../../components/select-field';
import { useT } from '../../i18n';

import { DEFAULT_MARKET_ID, MARKET_OPTIONS } from '../market/market-charts';
import { CAP_LIMITS } from '../social/capture-form';
import { describeCaptureError } from '../social/capture-errors';
import {
  SOURCES,
  platformLabelKey,
  socialPlatformForUrl,
  sourceKey,
  type SourceOption,
} from './source-catalog';

type Mode = 'search' | 'link';
type SubjectType = 'keyword' | 'niche' | 'listing';
type CapField = keyof typeof CAP_LIMITS;
type FieldErrors = Partial<Record<'keyword' | 'url' | 'subjectId' | CapField, string>>;

const KEYWORD_MAX_LENGTH = 200;
const DEFAULT_SOURCE: SourceOption = { family: 'marketplace', platform: 'etsy' };
const SUBJECT_TYPES: readonly SubjectType[] = ['keyword', 'niche', 'listing'];
const DEPTHS: readonly SocialCaptureTaskDepth[] = [
  'posts',
  'posts_metrics',
  'posts_metrics_comments',
];
const CAP_FIELDS = (Object.keys(CAP_LIMITS) as CapField[]).map((key) => ({
  key,
  labelKey: `social.form.${key}`,
  placeholderKey: `social.form.${key}.placeholder`,
  hintKey: `social.form.${key}.hint`,
}));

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

export interface CollectionComposerProps {
  /** Receives `marketplace:<id>` or `social:<id>` so the page can reveal the new row. */
  onStarted?: (rowKey: string) => void;
  /** Reveal the started row when the user clicks the confirmation link. */
  onViewTask?: (rowKey: string) => void;
  /** Render without the outer card chrome when hosted inside a dialog. */
  embedded?: boolean;
}

/**
 * One entry point for both families. The source tiles decide which fields
 * exist; required fields stay in the body, only capped extras fold away.
 */
export function CollectionComposer({
  onStarted,
  onViewTask,
  embedded = false,
}: CollectionComposerProps) {
  const t = useT();

  const [source, setSource] = useState<SourceOption>(DEFAULT_SOURCE);
  const [mode, setMode] = useState<Mode>('search');
  const [keyword, setKeyword] = useState('');
  const [url, setUrl] = useState('');
  const [marketId, setMarketId] = useState<string>(DEFAULT_MARKET_ID);
  const [subjectType, setSubjectType] = useState<SubjectType>('keyword');
  const [subjectId, setSubjectId] = useState('');
  const [depth, setDepth] = useState<SocialCaptureTaskDepth>('posts');
  const [caps, setCaps] = useState<Record<CapField, string>>(emptyCaps);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<
    { id: string; started: boolean; rowKey: string } | undefined
  >(undefined);
  const [detected, setDetected] = useState<SourceOption | undefined>(undefined);

  const family = source.family;
  const changedCaps = CAP_FIELDS.filter((field) => caps[field.key].trim() !== '').length;
  const advancedChanged = depth !== 'posts' || changedCaps > 0;

  const selectSource = (next: SourceOption): void => {
    setSource(next);
    setDetected(undefined);
    setErrors({});
    setStarted(undefined);
  };

  const handleUrlChange = (value: string): void => {
    setUrl(value);
    setErrors((current) => {
      const next = { ...current };
      delete next.url;
      return next;
    });

    const trimmed = value.trim();
    if (trimmed === '') {
      setDetected(undefined);
      return;
    }
    if (family === 'marketplace') {
      const platform = platformForCollectUrl(trimmed);
      if (platform === undefined) {
        setDetected(undefined);
        return;
      }
      setDetected({ family: 'marketplace', platform });
      setSource({ family: 'marketplace', platform });
      return;
    }
    const platform = socialPlatformForUrl(trimmed);
    if (platform === undefined) {
      setDetected(undefined);
      return;
    }
    setDetected({ family: 'social', platform });
    setSource({ family: 'social', platform });
  };

  const readCaps = (nextErrors: FieldErrors): Partial<Record<CapField, number>> => {
    const values: Partial<Record<CapField, number>> = {};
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
      values[field.key] = value;
    }
    return values;
  };

  const submitMarketplace = async (goal: string, linkUrl: string | undefined): Promise<void> => {
    const input: ResearchTaskInput =
      linkUrl === undefined
        ? { goal, platforms: [source.platform], mode: 'search', marketId }
        : { goal, platforms: [source.platform], mode: 'link', url: linkUrl, marketId };

    const task = await ResearchService.Create(
      input as unknown as Parameters<typeof ResearchService.Create>[0],
    );
    try {
      await ResearchService.Start({ id: task.id });
      setStarted({ id: task.id, started: true, rowKey: 'marketplace:' + task.id });
    } catch (error) {
      setStarted({ id: task.id, started: false, rowKey: 'marketplace:' + task.id });
      setSubmitError(describeCaptureError(error, t('collection.form.error.fallback')));
    }
    onStarted?.(`marketplace:${task.id}`);
  };

  const submitSocial = async (
    query: string | undefined,
    linkUrl: string | undefined,
    capValues: Partial<Record<CapField, number>>,
  ): Promise<void> => {
    const input: SocialStartCaptureInput = {
      platform: source.platform as SocialPlatform,
      target:
        linkUrl === undefined
          ? { kind: 'search', query: query ?? '' }
          : { kind: 'url', url: linkUrl },
      depth,
      subject: { type: subjectType, id: subjectId.trim() },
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

    const run = await SocialService.StartCapture(
      input as unknown as Parameters<typeof SocialService.StartCapture>[0],
    );
    setStarted({ id: run.id, started: true, rowKey: 'social:' + run.id });
    onStarted?.(`social:${run.id}`);
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitError(undefined);
    setStarted(undefined);

    const trimmedKeyword = keyword.trim();
    const trimmedUrl = url.trim();
    const nextErrors: FieldErrors = {};
    const isMarketplace = family === 'marketplace';
    const linkMode = mode === 'link';

    if (!linkMode) {
      if (trimmedKeyword === '') {
        nextErrors.keyword = t(
          isMarketplace
            ? 'collection.form.validation.keywordRequired'
            : 'social.form.validation.queryRequired',
        );
      } else if (trimmedKeyword.length > KEYWORD_MAX_LENGTH) {
        nextErrors.keyword = t(
          isMarketplace
            ? 'collection.form.validation.keywordTooLong'
            : 'social.form.validation.queryTooLong',
        );
      }
    } else if (trimmedUrl === '') {
      nextErrors.url = t('social.form.validation.urlRequired');
    } else if (!isHttpUrl(trimmedUrl)) {
      nextErrors.url = t('collection.form.validation.urlInvalid');
    } else if (isMarketplace && platformForCollectUrl(trimmedUrl) === undefined) {
      nextErrors.url = t('collection.form.validation.urlPlatform');
    }

    if (!isMarketplace && subjectId.trim() === '') {
      nextErrors.subjectId = t('social.form.validation.subjectIdRequired');
    }

    const capValues = isMarketplace ? {} : readCaps(nextErrors);

    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    setStarting(true);
    try {
      if (isMarketplace) {
        await submitMarketplace(
          linkMode ? trimmedUrl : trimmedKeyword,
          linkMode ? trimmedUrl : undefined,
        );
      } else {
        await submitSocial(
          linkMode ? undefined : trimmedKeyword,
          linkMode ? trimmedUrl : undefined,
          capValues,
        );
      }
    } catch (error) {
      setSubmitError(describeCaptureError(error, t('collection.form.error.fallback')));
    } finally {
      setStarting(false);
    }
  };

  const advancedLabel = advancedChanged
    ? t('collection.form.advancedSummary', {
        summary: [
          depth === 'posts' ? undefined : t(`social.form.depth.${depth}`),
          changedCaps === 0 ? undefined : t('collection.form.advancedCaps', { count: changedCaps }),
        ]
          .filter((part) => part !== undefined)
          .join(' · '),
      })
    : t('collection.form.advancedDefault');

  const submitButton = (
    <Button type="submit" size="sm" disabled={starting}>
      {starting ? t('collection.form.starting') : t('collection.form.start')}
    </Button>
  );

  return (
    <section
      aria-labelledby={embedded ? undefined : 'collection-composer-heading'}
      className={embedded ? 'flex min-h-0 flex-1 flex-col' : undefined}
    >
      <form
        noValidate
        className={embedded ? 'flex min-h-0 flex-1 flex-col' : undefined}
        onSubmit={(event) => void handleSubmit(event)}
      >
        <Card
          className={
            embedded
              ? 'flex min-h-0 flex-1 flex-col gap-0 overflow-hidden rounded-none border-0 bg-transparent py-0 ring-0'
              : undefined
          }
        >
          {embedded ? null : (
            <CardHeader>
              <CardTitle id="collection-composer-heading" role="heading" aria-level={2}>
                {t('collection.form.cardTitle')}
              </CardTitle>
              <CardDescription>{t('collection.form.description')}</CardDescription>
            </CardHeader>
          )}

          <CardContent
            className={
              embedded
                ? 'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-6'
                : 'flex flex-col gap-4'
            }
          >
            <fieldset className="flex flex-col gap-2">
              <legend className="text-xs font-medium text-muted-foreground">
                {t('collection.source.group.marketplace')}
              </legend>
              <div className="flex flex-wrap gap-2">
                {SOURCES.filter((candidate) => candidate.family === 'marketplace').map(
                  (candidate) => (
                    <SourceTile
                      key={sourceKey(candidate)}
                      source={candidate}
                      selected={sourceKey(candidate) === sourceKey(source)}
                      label={t(platformLabelKey(candidate))}
                      onSelect={selectSource}
                    />
                  ),
                )}
              </div>
            </fieldset>

            <fieldset className="flex flex-col gap-2">
              <legend className="text-xs font-medium text-muted-foreground">
                {t('collection.source.group.social')}
              </legend>
              <div className="flex flex-wrap gap-2">
                {SOURCES.filter((candidate) => candidate.family === 'social').map((candidate) => (
                  <SourceTile
                    key={sourceKey(candidate)}
                    source={candidate}
                    selected={sourceKey(candidate) === sourceKey(source)}
                    label={t(platformLabelKey(candidate))}
                    onSelect={selectSource}
                  />
                ))}
              </div>
            </fieldset>

            <div className="flex flex-wrap items-end gap-4">
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium">{t('collection.form.mode')}</span>
                <div className="flex gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={mode === 'search' ? 'default' : 'outline'}
                    aria-pressed={mode === 'search'}
                    onClick={() => {
                      setMode('search');
                      setErrors({});
                    }}
                  >
                    {family === 'marketplace'
                      ? t('collection.form.mode.search')
                      : t('social.form.targetKind.search')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={mode === 'link' ? 'default' : 'outline'}
                    aria-pressed={mode === 'link'}
                    onClick={() => {
                      setMode('link');
                      setErrors({});
                    }}
                  >
                    {family === 'marketplace'
                      ? t('collection.form.mode.link')
                      : t('social.form.targetKind.url')}
                  </Button>
                </div>
              </div>

              {family === 'marketplace' ? (
                <div className="w-48">
                  <SelectField
                    id="collection-market"
                    label={t('collection.form.market')}
                    value={marketId}
                    options={MARKET_OPTIONS.map((market) => ({
                      value: market.id,
                      label: market.name,
                    }))}
                    onValueChange={setMarketId}
                  />
                </div>
              ) : null}
            </div>

            {mode === 'search' ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collection-keyword">
                  {family === 'marketplace' ? t('collection.form.keyword') : t('social.form.query')}
                </Label>
                <Input
                  id="collection-keyword"
                  value={keyword}
                  placeholder={
                    family === 'marketplace'
                      ? t('collection.form.keywordPlaceholder')
                      : t('social.form.queryPlaceholder')
                  }
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={KEYWORD_MAX_LENGTH}
                  aria-invalid={errors.keyword === undefined ? undefined : true}
                  aria-describedby={
                    errors.keyword === undefined ? undefined : 'collection-keyword-error'
                  }
                  onChange={(event) => {
                    setKeyword(event.target.value);
                    setErrors((current) => {
                      const next = { ...current };
                      delete next.keyword;
                      return next;
                    });
                  }}
                />
                <FieldError id="collection-keyword-error" message={errors.keyword} />
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collection-url">
                  {family === 'marketplace' ? t('collection.form.url') : t('social.form.url')}
                </Label>
                <Input
                  id="collection-url"
                  type="url"
                  value={url}
                  placeholder={
                    family === 'marketplace'
                      ? t('collection.form.urlPlaceholder')
                      : t('social.form.urlPlaceholder')
                  }
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={errors.url === undefined ? undefined : true}
                  aria-describedby={errors.url === undefined ? undefined : 'collection-url-error'}
                  onChange={(event) => {
                    handleUrlChange(event.target.value);
                  }}
                />
                <FieldError id="collection-url-error" message={errors.url} />
                {detected === undefined ? null : (
                  <p className="text-xs text-muted-foreground">
                    {t('collection.form.detected', { platform: t(platformLabelKey(detected)) })}
                  </p>
                )}
              </div>
            )}

            {family === 'social' ? (
              <>
                <div className="grid gap-4 sm:grid-cols-2">
                  <SelectField
                    id="collection-subject-type"
                    label={t('social.form.subject.type')}
                    value={subjectType}
                    options={SUBJECT_TYPES.map((value) => ({
                      value,
                      label: t(`social.form.subject.${value}`),
                    }))}
                    onValueChange={(value) => setSubjectType(value as SubjectType)}
                  />
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor="collection-subject-id">{t('social.form.subject.id')}</Label>
                    <Input
                      id="collection-subject-id"
                      value={subjectId}
                      placeholder={t('social.form.subject.idPlaceholder')}
                      autoComplete="off"
                      aria-invalid={errors.subjectId === undefined ? undefined : true}
                      aria-describedby={
                        errors.subjectId === undefined ? undefined : 'collection-subject-error'
                      }
                      onChange={(event) => {
                        setSubjectId(event.target.value);
                        setErrors((current) => {
                          const next = { ...current };
                          delete next.subjectId;
                          return next;
                        });
                      }}
                    />
                    <FieldError id="collection-subject-error" message={errors.subjectId} />
                    <p className="text-xs text-muted-foreground">
                      {t('social.form.subject.idHint')}
                    </p>
                  </div>
                </div>

                <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
                  <CollapsibleTrigger
                    type="button"
                    className="flex items-center gap-1 text-sm text-muted-foreground"
                  >
                    <ChevronDown
                      className={`size-4 transition-transform ${advancedOpen ? 'rotate-180' : ''}`}
                      aria-hidden="true"
                    />
                    {advancedLabel}
                  </CollapsibleTrigger>
                  <CollapsibleContent className="flex flex-col gap-4 pt-3">
                    <SelectField
                      id="collection-depth"
                      label={t('social.form.depth')}
                      value={depth}
                      options={DEPTHS.map((value) => ({
                        value,
                        label: t(`social.form.depth.${value}`),
                      }))}
                      onValueChange={(value) => setDepth(value as SocialCaptureTaskDepth)}
                      hint={t('social.form.depthHint')}
                    />
                    <div className="grid gap-3 sm:grid-cols-2">
                      {CAP_FIELDS.map((field) => (
                        <div key={field.key} className="flex flex-col gap-1.5">
                          <Label htmlFor={`collection-${field.key}`}>{t(field.labelKey)}</Label>
                          <Input
                            id={`collection-${field.key}`}
                            inputMode="numeric"
                            value={caps[field.key]}
                            placeholder={t(field.placeholderKey)}
                            aria-invalid={errors[field.key] === undefined ? undefined : true}
                            aria-describedby={`collection-${field.key}-hint`}
                            onChange={(event) => {
                              const value = event.target.value;
                              setCaps((current) => ({ ...current, [field.key]: value }));
                              setErrors((current) => {
                                const next = { ...current };
                                delete next[field.key];
                                return next;
                              });
                            }}
                          />
                          <p
                            id={`collection-${field.key}-hint`}
                            className="text-xs text-muted-foreground"
                          >
                            {t(field.hintKey)}
                          </p>
                          <FieldError
                            id={`collection-${field.key}-error`}
                            message={errors[field.key]}
                          />
                        </div>
                      ))}
                    </div>
                  </CollapsibleContent>
                </Collapsible>
              </>
            ) : null}

            {submitError === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('collection.form.error.title')}</AlertTitle>
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            )}

            {started === undefined ? null : (
              <div
                role="status"
                className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
              >
                <span>
                  {started.started
                    ? t('collection.form.started', { id: started.id })
                    : t('collection.form.startedPending', { id: started.id })}
                </span>
                <Button
                  type="button"
                  variant="link"
                  size="xs"
                  className="h-auto p-0"
                  onClick={() => onViewTask?.(started.rowKey)}
                >
                  {t('collection.form.viewTask')}
                </Button>
              </div>
            )}
          </CardContent>

          <CardFooter className={embedded ? 'shrink-0 justify-end px-6 py-3' : 'justify-end'}>
            {submitButton}
          </CardFooter>
        </Card>
      </form>
    </section>
  );
}

interface SourceTileProps {
  source: SourceOption;
  selected: boolean;
  label: string;
  onSelect: (source: SourceOption) => void;
}

function SourceTile({ source, selected, label, onSelect }: SourceTileProps) {
  return (
    <Button
      type="button"
      size="sm"
      variant={selected ? 'secondary' : 'outline'}
      aria-pressed={selected}
      {...(selected ? { className: 'border-ring font-medium' } : {})}
      onClick={() => onSelect(source)}
    >
      {label}
    </Button>
  );
}
