import type { ReviewAnalysisState } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';

import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { AIProviderService } from '../../lib/bindings';

export interface ReviewAnalysisActionProps {
  analysis: ReviewAnalysisState | undefined;
  onAnalyze: (retryFailed: boolean) => Promise<void>;
}

/**
 * Manual trigger for rule baseline + AI review aspect analysis. The button is
 * driven by the persisted analysis state returned by the backend.
 */
export function ReviewAnalysisAction({ analysis, onAnalyze }: ReviewAnalysisActionProps) {
  const t = useT();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const providerQuery = useBindingQuery(['aiProviders', 'list'], () =>
    AIProviderService.ListProviders(),
  );

  const providers = Array.isArray(providerQuery.data) ? providerQuery.data : undefined;
  const providerConfigured = providers?.some((provider) => provider.enabled) ?? false;
  const showProviderMissing = providers !== undefined && !providerConfigured;

  const inProgress = analysis?.status === 'queued' || analysis?.status === 'running';
  const analyzed = analysis?.analyzedReviews ?? 0;
  const started = analyzed > 0 || (analysis !== undefined && analysis.status !== 'idle');
  const llmFailed =
    analysis?.llmStatus === 'failed' ||
    (analysis?.warnings ?? []).some((warning) => warning === 'product.reviewAnalysisLlmFailed');
  const retryFailed = analysis?.status === 'failed' || analysis?.status === 'partial' || llmFailed;

  const label = inProgress
    ? analysis?.status === 'queued'
      ? t('products.reviews.analysis.queued')
      : t('products.reviews.analysis.running')
    : submitting
      ? t('products.reviews.analysis.starting')
      : retryFailed
        ? t('products.reviews.analysis.retryFailed')
        : started
          ? t('products.reviews.analysis.update')
          : t('products.reviews.analysis.start');

  const handleClick = (): void => {
    if (submitting || inProgress) {
      return;
    }
    setSubmitting(true);
    setError(undefined);
    void (async () => {
      try {
        await onAnalyze(retryFailed);
      } catch (cause) {
        const message = cause instanceof Error ? cause.message : undefined;
        setError(redactFailureReason(message) ?? t('products.reviews.analysis.error'));
      } finally {
        setSubmitting(false);
      }
    })();
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={submitting || inProgress}
          onClick={handleClick}
        >
          {submitting || inProgress ? (
            <LoaderCircle data-icon="inline-start" className="animate-spin" aria-hidden="true" />
          ) : null}
          {label}
        </Button>
      </div>
      {error === undefined ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {showProviderMissing ? (
        <p className="text-xs text-muted-foreground">
          {t('products.reviews.analysis.providerMissing')}{' '}
          <a
            href="#/settings/ai-providers"
            className="font-medium text-foreground underline underline-offset-3"
          >
            {t('products.reviews.analysis.providerSettings')}
          </a>
        </p>
      ) : null}
    </div>
  );
}
