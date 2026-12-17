import type {
  KeywordDetail,
  KeywordMetricEstimate,
  KeywordObservation,
  KeywordProductRank,
  KeywordSerpResult,
  KeywordSerpSnapshot,
  TrendObservation,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Card, CardContent } from '@openscout/ui/components/card';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@openscout/ui/components/sheet';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { CircleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { KeywordsService } from '../../lib/bindings';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { EvidenceButton } from '../evidence/evidence-button';
import type { EvidenceDrawerItem } from '../evidence/evidence-drawer';
import { MISSING_VALUE, confidenceLabel } from '../products/format';
import {
  formatMetricLabel,
  formatPeriod,
  formatPlatformLabel,
  formatResultTypeLabel,
  formatTime,
  formatUnmeasured,
} from './format';

export interface KeywordDetailDrawerProps {
  keywordId: string | undefined;
  onClose: () => void;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm text-foreground">{children}</dd>
    </div>
  );
}

function resultEvidenceItems(snapshot: KeywordSerpSnapshot): EvidenceDrawerItem[] {
  const items: EvidenceDrawerItem[] = [];
  if (snapshot.evidenceId !== undefined) {
    items.push({ evidenceId: snapshot.evidenceId });
  }
  for (const result of snapshot.results) {
    if (result.evidenceId !== undefined) {
      items.push({ evidenceId: result.evidenceId, context: '#' + String(result.position) });
    }
  }
  return items;
}

function resultTypeVariant(type: KeywordSerpResult['resultType']) {
  return type === 'organic' ? 'secondary' : type === 'sponsored' ? 'default' : 'outline';
}

function SnapshotResultsTable({ results }: { results: readonly KeywordSerpResult[] }) {
  const t = useT();
  const sorted = [...results].sort((a, b) => a.position - b.position);
  return (
    <div className="overflow-x-auto rounded-md border border-border">
      <Table aria-label={t('keywords.detail.serp.resultsAria')}>
        <TableHeader>
          <TableRow>
            <TableHead>{t('keywords.detail.serp.position')}</TableHead>
            <TableHead>{t('keywords.detail.serp.type')}</TableHead>
            <TableHead>{t('keywords.detail.serp.resultTitle')}</TableHead>
            <TableHead>{t('keywords.detail.serp.listing')}</TableHead>
            <TableHead className="text-right">{t('keywords.detail.serp.price')}</TableHead>
            <TableHead className="text-right">{t('keywords.detail.serp.rating')}</TableHead>
            <TableHead className="text-right">{t('keywords.detail.serp.reviewCount')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((result) => (
            <TableRow key={result.id}>
              <TableCell>{result.position}</TableCell>
              <TableCell>
                <Badge variant={resultTypeVariant(result.resultType)}>
                  {formatResultTypeLabel(t, result.resultType)}
                </Badge>
              </TableCell>
              <TableCell className="whitespace-normal">{result.title ?? MISSING_VALUE}</TableCell>
              <TableCell>
                <div className="flex flex-col">
                  <span>{result.listingExternalId}</span>
                  <span className="text-xs text-muted-foreground">{result.platform}</span>
                </div>
              </TableCell>
              <TableCell className="text-right">
                {result.price === undefined
                  ? MISSING_VALUE
                  : result.currency === undefined
                    ? String(result.price)
                    : String(result.price) + ' ' + result.currency}
              </TableCell>
              <TableCell className="text-right">{result.rating ?? MISSING_VALUE}</TableCell>
              <TableCell className="text-right">{result.reviewCount ?? MISSING_VALUE}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function SerpSection({ snapshots }: { snapshots: readonly KeywordSerpSnapshot[] }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium text-foreground">{t('keywords.detail.serp.title')}</h3>
        <p className="text-xs text-muted-foreground">{t('keywords.detail.serp.description')}</p>
      </div>
      {snapshots.length === 0 ? (
        <EmptyState title={t('keywords.detail.serp.empty')} className="py-6" />
      ) : (
        <ul className="flex flex-col gap-3">
          {snapshots.map((snapshot) => {
            const evidenceItems = resultEvidenceItems(snapshot);
            return (
              <li key={snapshot.id}>
                <Card size="sm">
                  <CardContent className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <dl className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
                        <Field label={t('keywords.detail.serp.observedAt')}>
                          {formatTime(snapshot.observedAt)}
                        </Field>
                        <Field label={t('keywords.detail.serp.platform')}>
                          {formatPlatformLabel(t, snapshot.platformId)}
                        </Field>
                        <Field label={t('keywords.detail.serp.queryText')}>
                          {snapshot.queryText}
                        </Field>
                        <Field label={t('keywords.detail.serp.pageIndex')}>
                          {snapshot.pageIndex ?? MISSING_VALUE}
                        </Field>
                      </dl>
                      {evidenceItems.length === 0 ? null : <EvidenceButton items={evidenceItems} />}
                    </div>
                    {snapshot.results.length === 0 ? (
                      <p className="text-xs text-muted-foreground">{MISSING_VALUE}</p>
                    ) : (
                      <SnapshotResultsTable results={snapshot.results} />
                    )}
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function ObservedProductsSection({ products }: { products: readonly KeywordProductRank[] }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-sm font-medium text-foreground">{t('keywords.detail.products.title')}</h3>
      {products.length === 0 ? (
        <EmptyState title={t('keywords.detail.products.empty')} className="py-6" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('keywords.detail.products.name')}</TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.products.bestRank')}
                </TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.products.latestRank')}
                </TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.products.appearances')}
                </TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.products.sponsoredAppearances')}
                </TableHead>
                <TableHead>{t('keywords.detail.products.lastSeenAt')}</TableHead>
                <TableHead>{t('keywords.detail.products.platforms')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {products.map((product) => (
                <TableRow key={product.productId}>
                  <TableCell>
                    <a
                      className="underline underline-offset-3"
                      href={'#/products/' + encodeURIComponent(product.productId)}
                    >
                      {product.productName}
                    </a>
                  </TableCell>
                  <TableCell className="text-right">{product.bestRank}</TableCell>
                  <TableCell className="text-right">{product.latestRank}</TableCell>
                  <TableCell className="text-right">{product.appearances}</TableCell>
                  <TableCell className="text-right">{product.sponsoredAppearances}</TableCell>
                  <TableCell>{formatTime(product.lastSeenAt)}</TableCell>
                  <TableCell>{product.platforms.join(', ') || MISSING_VALUE}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}

function ObservationsSection({ observations }: { observations: readonly KeywordObservation[] }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t('keywords.detail.observations.title')}
      </h4>
      {observations.length === 0 ? (
        <EmptyState title={t('keywords.detail.observations.empty')} className="py-6" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('keywords.detail.observations.observedAt')}</TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.observations.searchVolume')}
                </TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.observations.trendIndex')}
                </TableHead>
                <TableHead>{t('keywords.detail.observations.sourceId')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {observations.map((observation) => (
                <TableRow key={observation.id}>
                  <TableCell>{formatTime(observation.observedAt)}</TableCell>
                  <TableCell className="text-right">
                    {formatUnmeasured(t, observation.searchVolume)}
                  </TableCell>
                  <TableCell className="text-right">
                    {formatUnmeasured(t, observation.trendIndex)}
                  </TableCell>
                  <TableCell>{observation.sourceId}</TableCell>
                  <TableCell>
                    {observation.evidenceId === undefined ? null : (
                      <EvidenceButton items={[{ evidenceId: observation.evidenceId }]} />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

function TrendPointsSection({ trendPoints }: { trendPoints: readonly TrendObservation[] }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t('keywords.detail.trendPoints.title')}
      </h4>
      {trendPoints.length === 0 ? (
        <EmptyState title={t('keywords.detail.trendPoints.empty')} className="py-6" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('keywords.detail.trendPoints.period')}</TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.trendPoints.value')}
                </TableHead>
                <TableHead>{t('keywords.detail.trendPoints.sourceId')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {trendPoints.map((point) => (
                <TableRow key={point.id}>
                  <TableCell>{formatPeriod(point.periodStart, point.periodEnd)}</TableCell>
                  <TableCell className="text-right">{point.value}</TableCell>
                  <TableCell>{point.sourceId}</TableCell>
                  <TableCell>
                    {point.evidenceId === undefined ? null : (
                      <EvidenceButton items={[{ evidenceId: point.evidenceId }]} />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

function estimateValue(estimate: KeywordMetricEstimate): string {
  return estimate.unit === undefined
    ? String(estimate.value)
    : String(estimate.value) + ' ' + estimate.unit;
}

function EstimatesSection({ estimates }: { estimates: readonly KeywordMetricEstimate[] }) {
  const t = useT();
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {t('keywords.detail.estimates.title')}
      </h4>
      {estimates.length === 0 ? (
        <EmptyState title={t('keywords.detail.estimates.empty')} className="py-6" />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('keywords.detail.estimates.metric')}</TableHead>
                <TableHead className="text-right">{t('keywords.detail.estimates.value')}</TableHead>
                <TableHead>{t('keywords.detail.estimates.sourceId')}</TableHead>
                <TableHead>{t('keywords.detail.estimates.method')}</TableHead>
                <TableHead className="text-right">
                  {t('keywords.detail.estimates.confidence')}
                </TableHead>
                <TableHead>{t('keywords.detail.estimates.period')}</TableHead>
                <TableHead>{t('keywords.detail.estimates.createdAt')}</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {estimates.map((estimate) => (
                <TableRow key={estimate.id}>
                  <TableCell>{formatMetricLabel(t, estimate.metric)}</TableCell>
                  <TableCell className="text-right">{estimateValue(estimate)}</TableCell>
                  <TableCell>{estimate.sourceId}</TableCell>
                  <TableCell className="whitespace-normal">{estimate.method}</TableCell>
                  <TableCell className="text-right">
                    {confidenceLabel(estimate.confidence)}
                  </TableCell>
                  <TableCell>{formatPeriod(estimate.periodStart, estimate.periodEnd)}</TableCell>
                  <TableCell>{formatTime(estimate.createdAt)}</TableCell>
                  <TableCell>
                    {estimate.evidenceId === undefined ? null : (
                      <EvidenceButton items={[{ evidenceId: estimate.evidenceId }]} />
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  );
}

function MetricsSection({ detail }: { detail: KeywordDetail }) {
  const t = useT();
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h3 className="text-sm font-medium text-foreground">
          {t('keywords.detail.metrics.title')}
        </h3>
        <p className="text-xs text-muted-foreground">{t('keywords.detail.metrics.attribution')}</p>
      </div>
      <ObservationsSection observations={detail.observations} />
      <TrendPointsSection trendPoints={detail.trendPoints} />
      <EstimatesSection estimates={detail.estimates} />
    </section>
  );
}

function DetailBody({ detail }: { detail: KeywordDetail }) {
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-foreground">{detail.keyword.term}</h2>
        {detail.keyword.marketId === undefined ? null : (
          <Badge variant="outline">{detail.keyword.marketId}</Badge>
        )}
      </div>
      <SerpSection snapshots={detail.snapshots} />
      <ObservedProductsSection products={detail.products} />
      <MetricsSection detail={detail} />
    </div>
  );
}

/**
 * Keyword detail drawer. Loads keywords.get for the selected id and shows SERP
 * snapshots, observed products and every external metric with its source and
 * method attribution.
 */
export function KeywordDetailDrawer({ keywordId, onClose }: KeywordDetailDrawerProps) {
  const t = useT();
  const query = useBindingQuery(
    ['keywords', 'get', { id: keywordId ?? '' }],
    () => KeywordsService.GetKeyword({ id: keywordId ?? '' }),
    { enabled: keywordId !== undefined },
  );
  const detail = query.data as unknown as KeywordDetail | undefined;

  const renderBody = () => {
    if (query.isLoading && detail === undefined) {
      return <LoadingState label={t('keywords.detail.loading')} rows={4} />;
    }
    if (query.error !== null && query.error !== undefined) {
      return (
        <div className="flex flex-col gap-2">
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('keywords.detail.loadErrorTitle')}</AlertTitle>
            <AlertDescription>
              {redactFailureReason(query.error.message) ?? t('keywords.detail.loadErrorFallback')}
            </AlertDescription>
          </Alert>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('keywords.retry')}
            </Button>
          </div>
        </div>
      );
    }
    if (detail === undefined) {
      return <EmptyState title={t('keywords.detail.notFound')} />;
    }
    return <DetailBody detail={detail} />;
  };

  return (
    <Sheet
      open={keywordId !== undefined}
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
    >
      <SheetContent side="right" className="w-full sm:max-w-3xl">
        <SheetHeader>
          <SheetTitle>{detail?.keyword.term ?? t('keywords.detail.title')}</SheetTitle>
          <SheetDescription>{t('keywords.detail.description')}</SheetDescription>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto px-4 pb-4">
          <div className="flex flex-col gap-4">
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                {t('keywords.detail.close')}
              </Button>
            </div>
            {renderBody()}
          </div>
        </div>
      </SheetContent>
    </Sheet>
  );
}
