import type { MarketWarning, TrendObservation } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '@product-scout/ui/components/chart';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@product-scout/ui/components/select';
import { cn } from '@product-scout/ui/lib/utils';
import { CircleAlert } from 'lucide-react';
import { CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts';

import { useI18n, useT, type TranslateFunction } from '../../i18n';

/**
 * Markets exposed by the first-phase Market Intelligence workspace. The id is
 * the market country code accepted by `market.*` inputs; the display name is
 * only a label and never fed back into IPC.
 */
export const MARKET_OPTIONS = [
  { id: 'US', name: 'United States', currency: 'USD' },
  { id: 'UK', name: 'United Kingdom', currency: 'GBP' },
  { id: 'DE', name: 'Germany', currency: 'EUR' },
  { id: 'FR', name: 'France', currency: 'EUR' },
  { id: 'CA', name: 'Canada', currency: 'CAD' },
  { id: 'AU', name: 'Australia', currency: 'AUD' },
  { id: 'SG', name: 'Singapore', currency: 'SGD' },
] as const;

export type MarketOption = (typeof MARKET_OPTIONS)[number];
export type MarketCode = MarketOption['id'];

export const DEFAULT_MARKET_ID: MarketCode = 'US';

export function marketName(id: string): string {
  return MARKET_OPTIONS.find((option) => option.id === id)?.name ?? id;
}

/** Display currency for the selector's market; never used as an IPC input. */
export function marketCurrency(id: string): string | undefined {
  return MARKET_OPTIONS.find((option) => option.id === id)?.currency;
}

export interface MarketViewError {
  code?: string;
  message: string;
}

/**
 * Normalizes an IPC failure into display text. Only the fields that exist are
 * copied so `exactOptionalPropertyTypes` callers can pass the result straight
 * through and tests can build plain error objects.
 */
export function normalizeMarketError(
  error: unknown,
  fallbackMessage = 'The market data could not be loaded.',
): MarketViewError | null {
  if (error === null || error === undefined) {
    return null;
  }

  const candidate = error as { code?: unknown; message?: unknown } | null;
  const message =
    typeof candidate?.message === 'string' && candidate.message.length > 0
      ? candidate.message
      : fallbackMessage;
  const code =
    typeof candidate?.code === 'string' && candidate.code.length > 0 ? candidate.code : undefined;

  return code === undefined ? { message } : { code, message };
}

export function marketErrorTitle(
  error: MarketViewError,
  subject: string,
  t: TranslateFunction,
): string {
  return error.code === 'NOT_IMPLEMENTED'
    ? t('market.error.notImplemented', { subject })
    : t('market.error.loadFailed', { subject: subject.toLowerCase() });
}

export function formatCount(value: number): string {
  return new Intl.NumberFormat('en-US').format(value);
}

export function formatConfidence(value: number): string {
  return `${Math.round(value * 100)}%`;
}

export function formatPrice(value: number, currency?: string): string {
  if (currency === undefined) {
    return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);
  }
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency,
      maximumFractionDigits: 2,
    }).format(value);
  } catch {
    return `${currency} ${formatPrice(value)}`;
  }
}

export function formatPriceRange(
  range: { minimum: number; maximum: number },
  currency?: string,
): string {
  return `${formatPrice(range.minimum, currency)} – ${formatPrice(range.maximum, currency)}`;
}

export function formatObservedPeriod(value: string, locale = 'en-US'): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleDateString(locale, { year: 'numeric', month: 'short' });
}

/** Label shared by the trigger and every option: `{id} — {name}`. */
export function marketOptionLabel(id: string): string {
  const option = MARKET_OPTIONS.find((candidate) => candidate.id === id);
  return option === undefined ? id : `${option.id} — ${option.name}`;
}

export interface MarketSelectorProps {
  value: MarketCode;
  onChange: (market: MarketCode) => void;
}

/** Shared market selector; the selected country code is the IPC `marketId`. */
export function MarketSelector({ value, onChange }: MarketSelectorProps) {
  const t = useT();
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (typeof next === 'string') {
          onChange(next as MarketCode);
        }
      }}
      itemToStringLabel={(id) => marketOptionLabel(String(id))}
    >
      <SelectTrigger
        size="sm"
        className="w-52 font-mono"
        /* Keep the selected market in the accessible name; an aria-label alone
           would hide the visible SelectValue from assistive technology. */
        aria-label={`${t('market.selector.label')}: ${marketOptionLabel(value)}`}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {MARKET_OPTIONS.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {marketOptionLabel(option.id)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export interface MarketWarningsProps {
  warnings: readonly MarketWarning[];
  /** Marks the warning block as blocking when the payload reports no data. */
  unavailable?: boolean;
  title?: string;
}

/**
 * Data-quality warnings and source caveats.
 *
 * The backend sends a locale-neutral `code` plus the English `message`. Known
 * codes are translated with the `market.warning.*` catalog; an unknown code
 * falls back to the English message rather than leaking a bare i18n key.
 */
export function MarketWarnings({ warnings, unavailable = false, title }: MarketWarningsProps) {
  const t = useT();
  if (warnings.length === 0) {
    return null;
  }

  return (
    <Alert variant={unavailable ? 'destructive' : 'default'}>
      <CircleAlert />
      <AlertTitle>
        {title ??
          (unavailable ? t('market.warnings.unavailable') : t('market.warnings.dataQuality'))}
      </AlertTitle>
      <AlertDescription>
        <ul className="flex list-disc flex-col gap-1 pl-4">
          {warnings.map((warning) => {
            const key = `market.warning.${warning.code}`;
            const translated = t(key, warning.params);
            return <li key={warning.code}>{translated === key ? warning.message : translated}</li>;
          })}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

export interface MarketMetricCardProps {
  label: string;
  value: string;
  detail?: string;
  /** Renders the value as explanatory copy instead of a large metric. */
  unavailable?: boolean;
}

export function MarketMetricCard({
  label,
  value,
  detail,
  unavailable = false,
}: MarketMetricCardProps) {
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

export interface PriceRangeChartProps {
  range: { minimum: number; maximum: number };
  average?: number | undefined;
  currency?: string | undefined;
}

/**
 * Price band from the competition payload. Only the supplied minimum, maximum
 * and optional average are drawn; no synthetic distribution is invented.
 */
export function PriceRangeChart({ range, average, currency }: PriceRangeChartProps) {
  const t = useT();
  const span = range.maximum - range.minimum;
  const averagePercent =
    average === undefined || span <= 0
      ? undefined
      : Math.min(100, Math.max(0, ((average - range.minimum) / span) * 100));

  return (
    <div className="flex flex-col gap-2">
      <div
        role="img"
        aria-label={t('market.competition.priceRange.aria', {
          min: formatPrice(range.minimum, currency),
          max: formatPrice(range.maximum, currency),
        })}
        className="relative h-2 rounded-full bg-muted"
      >
        <div className="absolute inset-0 rounded-full bg-primary/25" />
        {averagePercent === undefined ? null : (
          <span
            aria-hidden="true"
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-background bg-primary"
            style={{ left: `${averagePercent}%` }}
          />
        )}
      </div>
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>{formatPrice(range.minimum, currency)}</span>
        <span>{formatPrice(range.maximum, currency)}</span>
      </div>
    </div>
  );
}

export interface TrendSeriesKeyword {
  id: string;
  dataKey: string;
  label: string;
  color: string;
}

export type TrendSeriesPoint = Record<string, string | number>;

export interface TrendSeries {
  points: TrendSeriesPoint[];
  keywords: TrendSeriesKeyword[];
  observationCount: number;
}

interface TrendSeriesIdentity {
  keywordId: string;
  sourceId?: string | undefined;
}

function trendSeriesIdentity(observation: TrendObservation): TrendSeriesIdentity {
  return observation.sourceId === undefined || observation.sourceId.length === 0
    ? { keywordId: observation.keywordId }
    : { keywordId: observation.keywordId, sourceId: observation.sourceId };
}

function trendSeriesKey(identity: TrendSeriesIdentity): string {
  return identity.sourceId === undefined
    ? identity.keywordId
    : `${identity.keywordId}\u0000${identity.sourceId}`;
}

/**
 * Maps `TrendObservation[]` onto chart rows. Each `keywordId + sourceId`
 * pair is an independent series, so two sources for the same keyword and
 * period never overwrite or merge. Within one series the latest duplicate
 * wins; periods without an observation are absent rather than filled with an
 * inferred value.
 */
export function buildTrendSeries(
  observations: readonly TrendObservation[],
  labelKeyword: (id: string) => string = (id) => `Keyword ${id}`,
): TrendSeries {
  const identities = new Map<string, TrendSeriesIdentity>();
  for (const observation of observations) {
    const identity = trendSeriesIdentity(observation);
    const key = trendSeriesKey(identity);
    if (!identities.has(key)) {
      identities.set(key, identity);
    }
  }
  const sortedIdentities = [...identities.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  const keywords = sortedIdentities.map(([, identity], index) => ({
    id:
      identity.sourceId === undefined
        ? identity.keywordId
        : `${identity.keywordId}:${identity.sourceId}`,
    dataKey: `keyword_${index}`,
    label:
      identity.sourceId === undefined
        ? labelKeyword(identity.keywordId)
        : `${labelKeyword(identity.keywordId)} · ${identity.sourceId}`,
    color: `var(--chart-${(index % 5) + 1})`,
  }));
  const keywordBySeriesKey = new Map(
    sortedIdentities.map(([key], index) => [key, keywords[index]!] as const),
  );

  const latest = new Map<string, { observation: TrendObservation; seriesKey: string }>();
  for (const observation of observations) {
    const seriesKey = trendSeriesKey(trendSeriesIdentity(observation));
    latest.set(`${seriesKey}\u0000${observation.periodStart}`, { observation, seriesKey });
  }

  const latestEntries = [...latest.values()];
  const periods = [...new Set(latestEntries.map(({ observation }) => observation.periodStart))]
    .sort()
    .map((period) => ({ period }) as TrendSeriesPoint);
  const pointByPeriod = new Map(periods.map((point) => [String(point.period), point]));

  for (const { observation, seriesKey } of latestEntries) {
    const point = pointByPeriod.get(observation.periodStart);
    const keyword = keywordBySeriesKey.get(seriesKey);
    if (point === undefined || keyword === undefined) {
      continue;
    }
    point[keyword.dataKey] = observation.value;
  }

  return { points: periods, keywords, observationCount: latest.size };
}

export interface TrendLineChartProps {
  series: TrendSeries;
}

/** Multi-keyword trend line chart built only from supplied observations. */
export function TrendLineChart({ series }: TrendLineChartProps) {
  const t = useT();
  const { locale } = useI18n();
  const dateLocale = locale === 'zh-CN' ? 'zh-CN' : 'en-US';
  const observations = t(
    series.observationCount === 1
      ? 'market.trend.observations.one'
      : 'market.trend.observations.other',
    { count: series.observationCount },
  );
  const keywords = t(
    series.keywords.length === 1 ? 'market.trend.keywords.one' : 'market.trend.keywords.other',
    { count: series.keywords.length },
  );
  const config: ChartConfig = Object.fromEntries(
    series.keywords.map((keyword) => [
      keyword.dataKey,
      { label: keyword.label, color: keyword.color },
    ]),
  );

  return (
    <figure className="flex flex-col gap-2">
      <ChartContainer
        config={config}
        className="min-h-64 w-full"
        initialDimension={{ width: 720, height: 288 }}
        role="img"
        aria-label={t('market.trend.chart.aria')}
      >
        <LineChart data={series.points} margin={{ top: 12, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid vertical={false} />
          <XAxis
            dataKey="period"
            tickLine={false}
            axisLine={false}
            minTickGap={24}
            tickFormatter={(value: string) => formatObservedPeriod(value, dateLocale)}
          />
          <YAxis domain={['auto', 'auto']} width={48} tickLine={false} axisLine={false} />
          <ChartTooltip
            content={
              <ChartTooltipContent
                labelFormatter={(value) =>
                  formatObservedPeriod(
                    typeof value === 'string'
                      ? value
                      : typeof value === 'number'
                        ? String(value)
                        : '',
                    dateLocale,
                  )
                }
              />
            }
          />
          {series.keywords.map((keyword) => (
            <Line
              key={keyword.dataKey}
              type="monotone"
              dataKey={keyword.dataKey}
              name={keyword.label}
              stroke={keyword.color}
              strokeWidth={2}
              dot={false}
              connectNulls={false}
              isAnimationActive={false}
            />
          ))}
        </LineChart>
      </ChartContainer>
      <figcaption className="text-xs leading-5 text-muted-foreground">
        {t('market.trend.figcaption', { observations, keywords })}
      </figcaption>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {series.keywords.map((keyword) => (
          <li key={keyword.dataKey} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className="size-2 rounded-full"
              style={{ backgroundColor: keyword.color }}
            />
            <span>{keyword.label}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}
