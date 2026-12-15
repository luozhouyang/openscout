import type { ReviewAnalysisState, ReviewAspectSummary } from '@product-scout/contracts';

import { useT } from '../../i18n';
import { ANALYSIS_WARNING_KEYS } from './analysis/analysis-ui';

export interface ReviewAspectsSectionProps {
  aspects: readonly ReviewAspectSummary[] | undefined;
  analysis: ReviewAnalysisState | undefined;
}

function scoreWidth(score: number): string {
  return `${Math.max(0, Math.min(100, score))}%`;
}

/**
 * "Most mentioned aspects" projection shared by the reviews tab and the table
 * drawer. It shows rule results immediately; the LLM enhancement only changes
 * the same rows when a background pass finishes.
 */
export function ReviewAspectsSection({ aspects, analysis }: ReviewAspectsSectionProps) {
  const t = useT();
  const rows = aspects ?? [];
  const inProgress = analysis?.status === 'queued' || analysis?.status === 'running';
  const analysisWarnings = analysis?.warnings ?? [];

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-medium">{t('products.reviews.aspects.title')}</h3>
        <span className="text-xs text-muted-foreground">
          {analysis === undefined
            ? t('products.reviews.aspects.idle')
            : inProgress
              ? t('products.reviews.aspects.progress', {
                  analyzed: analysis.analyzedReviews,
                  total: analysis.totalReviews,
                })
              : analysis.method === 'rule+llm'
                ? t('products.reviews.aspects.method.llm')
                : t('products.reviews.aspects.method.rule')}
        </span>
      </div>

      {inProgress ? (
        <div
          className="h-1 overflow-hidden rounded bg-muted"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={analysis.totalReviews}
          aria-valuenow={analysis.analyzedReviews}
        >
          <span
            className="block h-full bg-primary transition-[width]"
            style={{
              width:
                analysis.totalReviews === 0
                  ? '0%'
                  : `${Math.round((analysis.analyzedReviews / analysis.totalReviews) * 100)}%`,
            }}
          />
        </div>
      ) : null}

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {inProgress
            ? t('products.reviews.aspects.analyzing')
            : t('products.reviews.aspects.empty')}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((aspect) => {
            const key = `products.reviews.aspect.${aspect.aspectId}`;
            const localized = t(key);
            const label = localized === key ? aspect.label : localized;
            return (
              <li key={aspect.aspectId} className="rounded-md border border-border p-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{label}</span>
                  <span className="text-xs text-muted-foreground">
                    {t('products.reviews.aspects.mentions', { count: aspect.reviewCount })}
                  </span>
                </div>
                <div className="mt-2 flex flex-col gap-1">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="w-14 text-muted-foreground">
                      {t('products.reviews.aspects.positive')}
                    </span>
                    <span className="h-2 flex-1 overflow-hidden rounded bg-muted">
                      <span
                        className="block h-full bg-emerald-500"
                        style={{ width: scoreWidth(aspect.positiveScore) }}
                      />
                    </span>
                    <span className="w-10 text-right tabular-nums">
                      {Math.round(aspect.positiveScore)}%
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    <span className="w-14 text-muted-foreground">
                      {t('products.reviews.aspects.negative')}
                    </span>
                    <span className="h-2 flex-1 overflow-hidden rounded bg-muted">
                      <span
                        className="block h-full bg-rose-500"
                        style={{ width: scoreWidth(aspect.negativeScore) }}
                      />
                    </span>
                    <span className="w-10 text-right tabular-nums">
                      {Math.round(aspect.negativeScore)}%
                    </span>
                  </div>
                </div>
                {aspect.quotes.length === 0 ? null : (
                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                      {t('products.reviews.aspects.quotes', { count: aspect.quotes.length })}
                    </summary>
                    <ul className="mt-1.5 flex flex-col gap-1.5">
                      {aspect.quotes.map((quote) => (
                        <li
                          key={`${quote.reviewId}:${quote.text}`}
                          className="rounded bg-muted/60 px-2 py-1 text-xs whitespace-pre-wrap break-words"
                        >
                          “{quote.text}”
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {analysisWarnings.length === 0 ? null : (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {analysisWarnings.map((warning) => {
            const key = ANALYSIS_WARNING_KEYS[warning];
            return <li key={warning}>{key === undefined ? warning : t(key)}</li>;
          })}
        </ul>
      )}

      {analysis !== undefined &&
      analysis.pendingLlmReviews > 0 &&
      analysis.llmStatus !== 'failed' &&
      analysis.llmStatus !== 'unavailable' ? (
        <p className="text-xs text-muted-foreground">
          {t('products.reviews.aspects.pendingLlm', {
            count: analysis.pendingLlmReviews,
          })}
        </p>
      ) : null}
    </section>
  );
}
