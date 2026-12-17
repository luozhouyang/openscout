import { ProductsService } from '../../lib/bindings';
import type { ProductBackfillKeywordsResult } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';

export interface KeywordBackfillAlertProps {
  onCompleted?: (() => void) | undefined;
}

const LOCAL_PATH_PATTERN = /(?:\/Users|\/home|\/private\/var|\/var|\/tmp|[A-Za-z]:\\)[^\s:'"]*/gu;

function safeFailureMessage(cause: unknown, fallback: string): string {
  const raw = cause instanceof Error ? cause.message : undefined;
  const firstLine = raw?.split(/\r?\n/u)[0]?.trim();
  const redacted = redactFailureReason(
    firstLine === undefined || firstLine.length === 0 ? undefined : firstLine,
  );
  if (redacted === undefined) {
    return fallback;
  }
  const sanitized = redacted.replace(LOCAL_PATH_PATTERN, '[local path]').trim();
  return sanitized.length === 0 ? fallback : sanitized;
}

/**
 * Shown on the products page when no keywords exist yet. The user previews the
 * historical search backfill (no writes), then explicitly confirms execution
 * after a backup warning. Errors are redacted before display.
 */
export function KeywordBackfillAlert({ onCompleted }: KeywordBackfillAlertProps) {
  const t = useT();
  const [previewing, setPreviewing] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [stats, setStats] = useState<ProductBackfillKeywordsResult | undefined>(undefined);
  const [resultKind, setResultKind] = useState<'preview' | 'execution' | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  const showError = (cause: unknown): void => {
    setError(
      t('products.backfill.error', {
        message: safeFailureMessage(cause, t('products.backfill.errorFallback')),
      }),
    );
  };

  const preview = async (): Promise<void> => {
    setPreviewing(true);
    setError(undefined);
    try {
      const result = await ProductsService.BackfillKeywords({ dryRun: true });
      setStats({ ...result, warnings: result.warnings ?? [] });
      setResultKind('preview');
      setPreviewed(true);
    } catch (cause) {
      showError(cause);
    } finally {
      setPreviewing(false);
    }
  };

  const execute = async (): Promise<void> => {
    setConfirming(false);
    setExecuting(true);
    setError(undefined);
    try {
      const result = await ProductsService.BackfillKeywords({ dryRun: false });
      setStats({ ...result, warnings: result.warnings ?? [] });
      setResultKind('execution');
      onCompleted?.();
    } catch (cause) {
      showError(cause);
    } finally {
      setExecuting(false);
    }
  };

  return (
    <Alert>
      <CircleAlert aria-hidden="true" />
      <AlertTitle>{t('products.backfill.title')}</AlertTitle>
      <AlertDescription className="flex flex-col gap-3">
        <p>{t('products.backfill.description')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={previewing || executing}
            onClick={() => {
              void preview();
            }}
          >
            {previewing ? t('products.backfill.previewing') : t('products.backfill.preview')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!previewed || previewing || executing}
            onClick={() => {
              setConfirming(true);
            }}
          >
            {executing ? t('products.backfill.executing') : t('products.backfill.execute')}
          </Button>
        </div>

        {confirming ? (
          <div className="flex flex-col gap-2 rounded-md border border-border p-3">
            <p className="font-medium text-foreground">{t('products.backfill.confirmTitle')}</p>
            <p>{t('products.backfill.confirmDescription')}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={executing}
                onClick={() => {
                  setConfirming(false);
                }}
              >
                {t('products.backfill.cancel')}
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={executing}
                onClick={() => {
                  void execute();
                }}
              >
                {t('products.backfill.confirm')}
              </Button>
            </div>
          </div>
        ) : null}

        {error === undefined ? null : (
          <Alert variant="destructive">
            <CircleAlert aria-hidden="true" />
            <AlertTitle>{t('products.backfill.errorTitle')}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {stats === undefined ? null : (
          <div className="flex flex-col gap-1 text-foreground">
            <p className="font-medium">
              {t(
                resultKind === 'execution'
                  ? 'products.backfill.resultStats'
                  : 'products.backfill.previewStats',
              )}
            </p>
            <ul className="grid gap-1 text-sm sm:grid-cols-2">
              <li>{t('products.backfill.stats.tasksScanned', { count: stats.tasksScanned })}</li>
              <li>
                {t('products.backfill.stats.tasksWithChunks', { count: stats.tasksWithChunks })}
              </li>
              <li>
                {t('products.backfill.stats.listingsScanned', { count: stats.listingsScanned })}
              </li>
              <li>
                {t('products.backfill.stats.keywordsCreated', { count: stats.keywordsCreated })}
              </li>
              <li>{t('products.backfill.stats.linksCreated', { count: stats.linksCreated })}</li>
              <li>
                {t('products.backfill.stats.linksConfirmed', { count: stats.linksConfirmed })}
              </li>
              <li>{t('products.backfill.stats.linksProposed', { count: stats.linksProposed })}</li>
            </ul>
            {stats.warnings.length === 0 ? null : (
              <div>
                <p className="font-medium">{t('products.backfill.warnings')}</p>
                <ul className="list-disc pl-5 text-sm">
                  {stats.warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </AlertDescription>
    </Alert>
  );
}
