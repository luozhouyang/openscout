import type {
  ProductMetric,
  ProductPriceDistribution,
  ProductSeasonality,
} from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { cn } from '@product-scout/ui/lib/utils';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { useI18n, useT } from '../../../i18n';
import { EvidenceDrawer } from '../../evidence/evidence-drawer';
import {
  MARKET_OPTIONS,
  formatConfidence,
  formatCount,
  formatPrice,
} from '../../market/market-charts';

/**
 * Shared building blocks for the product analysis tabs.
 *
 * Every value rendered here comes from an analysis payload. Missing metrics
 * are omitted by the tabs instead of being replaced with a zero, and the
 * evidence list only ever shows persisted ids returned by the service.
 */

export const DEFAULT_ANALYSIS_MARKET_ID = 'US';

/** Period choices offered by the detail page; the default is 90 days. */
export const ANALYSIS_PERIOD_OPTIONS = [30, 90, 180, 365] as const;

export const DEFAULT_ANALYSIS_PERIOD_DAYS = 90;

const SUPPORTED_MARKET_IDS = new Set<string>(MARKET_OPTIONS.map((option) => option.id));

/**
 * Normalizes a target market from a linked opportunity into one the market
 * handlers accept. The analysis service resolves `GB` and `UK` to the same
 * country, but only `UK` is exposed by the selector, so `GB` is folded into it.
 */
export function normalizeAnalysisMarketId(value: string | undefined): string {
  const candidate = value?.trim().toUpperCase();
  if (candidate === undefined || candidate.length === 0) {
    return DEFAULT_ANALYSIS_MARKET_ID;
  }
  const normalized = candidate === 'GB' ? 'UK' : candidate;
  return SUPPORTED_MARKET_IDS.has(normalized) ? normalized : DEFAULT_ANALYSIS_MARKET_ID;
}

/** Builds the demand-analysis period ending now; the start is `days` earlier. */
export function periodForDays(
  days: number,
  endedAt: Date = new Date(),
): { start: string; end: string } {
  const end = endedAt;
  const start = new Date(end.getTime() - days * 24 * 60 * 60 * 1000);
  return { start: start.toISOString(), end: end.toISOString() };
}

/**
 * Warning codes emitted by `ProductAnalysisService`, mapped to catalog keys.
 * An unknown code is rendered verbatim rather than dropped.
 */
export const ANALYSIS_WARNING_KEYS: Readonly<Record<string, string>> = Object.freeze({
  'product.noOwnListings': 'products.detail.analysis.warning.noOwnListings',
  'product.keywordsMissing': 'products.detail.analysis.warning.keywordsMissing',
  'product.keywordNotTaggedToMarket': 'products.detail.analysis.warning.keywordNotTaggedToMarket',
  'product.competitorsMissing': 'products.detail.analysis.warning.competitorsMissing',
  'product.reviewsMissing': 'products.detail.analysis.warning.reviewsMissing',
  'product.reviewsWithoutEvidence': 'products.detail.analysis.warning.reviewsWithoutEvidence',
  'product.reviewSampleTruncated': 'products.detail.analysis.warning.reviewSampleTruncated',
  'product.priceSignalsMissing': 'products.detail.analysis.warning.priceSignalsMissing',
  'product.marketCurrencyMismatch': 'products.detail.analysis.warning.marketCurrencyMismatch',
  'product.mixedCurrencies': 'products.detail.analysis.warning.mixedCurrencies',
  'product.customerCompetitorCohort': 'products.detail.analysis.warning.customerCompetitorCohort',
  'product.socialCommentsIncluded': 'products.detail.analysis.warning.socialCommentsIncluded',
});

/**
 * Warning codes that are meaningful per tab. The service returns one shared
 * scope warning list, so each tab keeps only its own context plus unknown
 * codes, which are always shown verbatim.
 */
export const DEMAND_WARNING_CODES = Object.freeze([
  'product.noOwnListings',
  'product.keywordsMissing',
  'product.keywordNotTaggedToMarket',
  'product.marketCurrencyMismatch',
  'product.mixedCurrencies',
]);

export const COMPETITION_WARNING_CODES = Object.freeze([
  'product.noOwnListings',
  'product.competitorsMissing',
  'product.reviewsMissing',
  'product.reviewsWithoutEvidence',
  'product.marketCurrencyMismatch',
  'product.mixedCurrencies',
]);

export const CUSTOMER_WARNING_CODES = Object.freeze([
  'product.noOwnListings',
  'product.keywordsMissing',
  'product.keywordNotTaggedToMarket',
  'product.reviewsMissing',
  'product.reviewsWithoutEvidence',
  'product.priceSignalsMissing',
  'product.customerCompetitorCohort',
  'product.socialCommentsIncluded',
]);

/**
 * Keeps warnings relevant to a tab. A known code outside the tab's list is
 * dropped; an unknown code is always kept so it can never be lost silently.
 */
export function filterAnalysisWarnings(
  warnings: readonly string[],
  relevantCodes: readonly string[],
): string[] {
  const relevant = new Set(relevantCodes);
  return warnings.filter((code) => ANALYSIS_WARNING_KEYS[code] === undefined || relevant.has(code));
}

export interface AnalysisWarningsProps {
  warnings: readonly string[];
  /** When set, known codes outside this list are omitted for this tab. */
  relevantCodes?: readonly string[] | undefined;
}

/** Data-quality warnings; known codes are localized, unknown codes stay raw. */
export function AnalysisWarnings({ warnings, relevantCodes }: AnalysisWarningsProps) {
  const t = useT();
  const visible =
    relevantCodes === undefined ? [...warnings] : filterAnalysisWarnings(warnings, relevantCodes);
  if (visible.length === 0) {
    return null;
  }
  return (
    <Alert>
      <CircleAlert />
      <AlertTitle>{t('products.detail.analysis.warnings.title')}</AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1 pl-4">
          {visible.map((code, index) => {
            const key = ANALYSIS_WARNING_KEYS[code];
            return (
              <li key={`${index}:${code}`}>
                {key === undefined ? <code className="font-mono text-xs">{code}</code> : t(key)}
              </li>
            );
          })}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The scope caveat every analysis tab shows: results come from local persisted
 * rows, never platform-wide totals.
 */
export function AnalysisScopeNote() {
  const t = useT();
  return (
    <p className="text-xs leading-5 text-muted-foreground">{t('products.detail.analysis.scope')}</p>
  );
}

export interface AnalysisMetricCardProps {
  label: string;
  value: string;
  detail?: string | undefined;
  unavailable?: boolean;
}

/** One sourced metric; `unavailable` renders explanatory copy, never a zero. */
export function AnalysisMetricCard({
  label,
  value,
  detail,
  unavailable = false,
}: AnalysisMetricCardProps) {
  return (
    <Card size="sm" className="min-h-32">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>
          {label}
        </CardTitle>
        {detail === undefined ? null : <CardDescription>{detail}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-1 items-end">
        <p
          className={cn(
            'tabular-nums',
            unavailable
              ? 'text-sm leading-6 text-muted-foreground'
              : 'text-2xl font-semibold text-foreground',
          )}
        >
          {value}
        </p>
      </CardContent>
    </Card>
  );
}

/** Metric value with its unit; callers only render metrics that exist. */
export function formatMetricValue(metric: ProductMetric): string {
  return `${formatCount(metric.value)}${metric.unit === undefined ? '' : ` ${metric.unit}`}`;
}

export function metricConfidence(metric: ProductMetric): string {
  return `${Math.round(metric.confidence * 100)}%`;
}

export { formatConfidence, formatCount, formatPrice };

export type { ProductMetric, ProductPriceDistribution, ProductSeasonality };

export function formatPeriodDate(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  return date.toLocaleDateString(locale === 'zh-CN' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function monthName(month: number, locale: string): string {
  return new Date(Date.UTC(2020, month - 1, 1)).toLocaleDateString(
    locale === 'zh-CN' ? 'zh-CN' : 'en-US',
    { month: 'long' },
  );
}

export interface PriceDistributionProps {
  distribution: ProductPriceDistribution;
}

/** Price band and quartiles from the supply side; only supplied values appear. */
export function PriceDistribution({ distribution }: PriceDistributionProps) {
  const t = useT();
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <div>
        <dt className="text-xs text-muted-foreground">{t('products.detail.analysis.price.min')}</dt>
        <dd className="tabular-nums">{formatPrice(distribution.min, distribution.currency)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">{t('products.detail.analysis.price.p25')}</dt>
        <dd className="tabular-nums">{formatPrice(distribution.p25, distribution.currency)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.price.median')}
        </dt>
        <dd className="tabular-nums">{formatPrice(distribution.median, distribution.currency)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">{t('products.detail.analysis.price.p75')}</dt>
        <dd className="tabular-nums">{formatPrice(distribution.p75, distribution.currency)}</dd>
      </div>
      <div className="col-span-2">
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.price.range')}
        </dt>
        <dd className="tabular-nums">
          {formatPrice(distribution.min, distribution.currency)} –{' '}
          {formatPrice(distribution.max, distribution.currency)}
        </dd>
      </div>
      <div className="col-span-2">
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.price.sample')}
        </dt>
        <dd className="tabular-nums">
          {t('products.detail.analysis.price.sampleValue', {
            count: distribution.sampleSize,
            confidence: formatConfidence(distribution.confidence),
          })}
        </dd>
      </div>
    </dl>
  );
}

export function SeasonalitySummary({ seasonality }: { seasonality: ProductSeasonality }) {
  const t = useT();
  const { locale } = useI18n();
  return (
    <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
      <div>
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.seasonality.peak')}
        </dt>
        <dd>{monthName(seasonality.peakMonth, locale)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.seasonality.trough')}
        </dt>
        <dd>{monthName(seasonality.troughMonth, locale)}</dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.seasonality.months')}
        </dt>
        <dd className="tabular-nums">
          {t('products.detail.analysis.seasonality.monthsValue', {
            observed: seasonality.monthsObserved,
            sample: seasonality.sampleSize,
          })}
        </dd>
      </div>
      <div>
        <dt className="text-xs text-muted-foreground">
          {t('products.detail.analysis.seasonality.confidence')}
        </dt>
        <dd className="tabular-nums">{formatConfidence(seasonality.confidence)}</dd>
      </div>
    </dl>
  );
}

export interface AnalysisEvidenceProps {
  evidenceIds: readonly string[];
}

/** Persisted evidence ids; each opens the shared evidence drawer. */
export function AnalysisEvidence({ evidenceIds }: AnalysisEvidenceProps) {
  const t = useT();
  const [evidenceId, setEvidenceId] = useState<string | undefined>(undefined);
  if (evidenceIds.length === 0) {
    return null;
  }
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-sm font-medium text-foreground">
        {t('products.detail.analysis.evidence.title')}
      </h3>
      <div className="flex flex-wrap gap-2">
        {evidenceIds.map((id) => (
          <Button
            key={id}
            type="button"
            size="sm"
            variant="outline"
            aria-label={t('products.detail.analysis.evidence.viewAria', { id })}
            onClick={() => {
              setEvidenceId(id);
            }}
          >
            {t('products.detail.analysis.evidence.view')}
          </Button>
        ))}
      </div>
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
