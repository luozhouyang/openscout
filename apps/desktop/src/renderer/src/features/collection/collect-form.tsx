import {
  COLLECT_PLATFORMS,
  platformForCollectUrl,
  type CollectPlatform,
  type ResearchTask,
  type ResearchTaskInput,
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
import { invokeIpc } from '../../lib/ipc';
import { DEFAULT_MARKET_ID, MARKET_OPTIONS } from '../market/market-charts';
import { describeCaptureError } from '../social/capture-errors';

type CollectMode = 'search' | 'link';
type FieldErrors = Partial<Record<'keyword' | 'url', string>>;

const selectClassName =
  'h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30';

/** Keyword limit shared with the collection service input contract. */
const KEYWORD_MAX_LENGTH = 200;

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

export interface CollectFormProps {
  /** Called with the real task row returned by `research.create`. */
  onStarted?: (task: ResearchTask) => void;
}

/**
 * Start one e-commerce collection task.
 *
 * Creation and start are two contract calls (`research.create` then
 * `research.start`). A task that was created but failed to start is reported
 * honestly and stays in the task list, where it can be started again.
 */
export function CollectForm({ onStarted }: CollectFormProps) {
  const t = useT();

  const [mode, setMode] = useState<CollectMode>('search');
  const [platform, setPlatform] = useState<CollectPlatform>('etsy');
  const [marketId, setMarketId] = useState<string>(DEFAULT_MARKET_ID);
  const [keyword, setKeyword] = useState('');
  const [url, setUrl] = useState('');

  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitError, setSubmitError] = useState<string | undefined>(undefined);
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<{ id: string; started: boolean } | undefined>(undefined);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setSubmitError(undefined);
    setStarted(undefined);

    const trimmedKeyword = keyword.trim();
    const trimmedUrl = url.trim();
    const nextErrors: FieldErrors = {};

    let input: ResearchTaskInput | undefined;
    if (mode === 'search') {
      if (trimmedKeyword === '') {
        nextErrors.keyword = t('collection.form.validation.keywordRequired');
      } else if (trimmedKeyword.length > KEYWORD_MAX_LENGTH) {
        nextErrors.keyword = t('collection.form.validation.keywordTooLong');
      } else {
        input = { goal: trimmedKeyword, platforms: [platform], mode: 'search', marketId };
      }
    } else {
      const detected = trimmedUrl === '' ? undefined : platformForCollectUrl(trimmedUrl);
      if (trimmedUrl === '') {
        nextErrors.url = t('collection.form.validation.urlRequired');
      } else if (!isHttpUrl(trimmedUrl)) {
        nextErrors.url = t('collection.form.validation.urlInvalid');
      } else if (detected === undefined) {
        nextErrors.url = t('collection.form.validation.urlPlatform');
      } else {
        input = { goal: trimmedUrl, platforms: [detected], mode: 'link', url: trimmedUrl };
      }
    }

    setErrors(nextErrors);
    if (input === undefined) {
      return;
    }

    setStarting(true);
    try {
      const task = await invokeIpc('research.create', input);
      try {
        await invokeIpc('research.start', { id: task.id });
        setStarted({ id: task.id, started: true });
      } catch (error) {
        setStarted({ id: task.id, started: false });
        setSubmitError(describeCaptureError(error, t('collection.form.error.fallback')));
      }
      onStarted?.(task);
    } catch (error) {
      setSubmitError(describeCaptureError(error, t('collection.form.error.fallback')));
    } finally {
      setStarting(false);
    }
  };

  return (
    <section aria-labelledby="collection-form-heading" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 id="collection-form-heading" className="text-lg font-semibold">
          {t('collection.form.title')}
        </h2>
        <p className="text-sm text-muted-foreground">{t('collection.form.description')}</p>
      </div>

      <Card size="sm">
        <form
          noValidate
          onSubmit={(event) => {
            void handleSubmit(event);
          }}
        >
          <CardHeader>
            <CardTitle>{t('collection.form.cardTitle')}</CardTitle>
            <CardDescription>{t('collection.form.description')}</CardDescription>
          </CardHeader>

          <CardContent className="flex flex-col gap-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collection-mode">{t('collection.form.mode')}</Label>
                <select
                  id="collection-mode"
                  className={selectClassName}
                  value={mode}
                  onChange={(event) => {
                    setMode(event.target.value as CollectMode);
                    setErrors({});
                    setStarted(undefined);
                  }}
                >
                  <option value="search">{t('collection.form.mode.search')}</option>
                  <option value="link">{t('collection.form.mode.link')}</option>
                </select>
              </div>

              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collection-platform">{t('collection.form.platform')}</Label>
                <select
                  id="collection-platform"
                  className={selectClassName}
                  value={platform}
                  disabled={mode === 'link'}
                  aria-describedby={mode === 'link' ? 'collection-platform-detected' : undefined}
                  onChange={(event) => setPlatform(event.target.value as CollectPlatform)}
                >
                  {COLLECT_PLATFORMS.map((value) => (
                    <option key={value} value={value}>
                      {t(`collection.platform.${value}`)}
                    </option>
                  ))}
                </select>
                {mode === 'link' ? (
                  <p id="collection-platform-detected" className="text-xs text-muted-foreground">
                    {t('collection.form.platformDetected')}
                  </p>
                ) : null}
              </div>
            </div>

            {mode === 'search' ? (
              <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_10rem]">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="collection-keyword">{t('collection.form.keyword')}</Label>
                  <Input
                    id="collection-keyword"
                    value={keyword}
                    placeholder={t('collection.form.keywordPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={KEYWORD_MAX_LENGTH}
                    aria-invalid={errors.keyword === undefined ? undefined : true}
                    aria-describedby={
                      errors.keyword === undefined ? undefined : 'collection-keyword-error'
                    }
                    onChange={(event) => {
                      setKeyword(event.target.value);
                      setErrors((current) => withoutError(current, 'keyword'));
                    }}
                  />
                  <FieldError id="collection-keyword-error" message={errors.keyword} />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="collection-market">{t('collection.form.market')}</Label>
                  <select
                    id="collection-market"
                    className={selectClassName}
                    value={marketId}
                    onChange={(event) => setMarketId(event.target.value)}
                  >
                    {MARKET_OPTIONS.map((market) => (
                      <option key={market.id} value={market.id}>
                        {market.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground">{t('collection.form.marketHelp')}</p>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="collection-url">{t('collection.form.url')}</Label>
                <Input
                  id="collection-url"
                  type="url"
                  value={url}
                  placeholder={t('collection.form.urlPlaceholder')}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={errors.url === undefined ? undefined : true}
                  aria-describedby={errors.url === undefined ? undefined : 'collection-url-error'}
                  onChange={(event) => {
                    const value = event.target.value;
                    setUrl(value);
                    setErrors((current) => withoutError(current, 'url'));
                    // The link itself identifies its marketplace; keep the
                    // select in step so the contract's one-platform rule is
                    // always satisfied by the URL that is actually sent.
                    const detected = platformForCollectUrl(value.trim());
                    if (detected !== undefined) {
                      setPlatform(detected);
                    }
                  }}
                />
                <FieldError id="collection-url-error" message={errors.url} />
              </div>
            )}

            <p className="text-xs text-muted-foreground">{t('collection.extension.hint')}</p>

            {submitError === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('collection.form.error.title')}</AlertTitle>
                <AlertDescription>{submitError}</AlertDescription>
              </Alert>
            )}

            {started === undefined ? null : (
              <p role="status" className="text-sm text-muted-foreground">
                {started.started
                  ? t('collection.form.started', { id: started.id })
                  : t('collection.form.startedPending', { id: started.id })}
              </p>
            )}
          </CardContent>

          <CardFooter className="mt-4 justify-end">
            <Button type="submit" size="sm" disabled={starting}>
              {starting ? t('collection.form.starting') : t('collection.form.start')}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </section>
  );
}
