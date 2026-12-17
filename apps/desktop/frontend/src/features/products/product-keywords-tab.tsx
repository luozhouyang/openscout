import { KeywordsService, ProductsService } from '../../lib/bindings';
import type {
  KeywordSourceKind,
  ProductKeywordInsight,
  ProductObservedKeyword,
  ProductKeywordsResult,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, RefreshCw } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { LoadingState } from '../../components/loading-state';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';

import { EvidenceButton } from '../evidence/evidence-button';
import { MISSING_VALUE, confidenceLabel } from './format';

const EXTRACTED_SOURCE_KINDS: ReadonlySet<KeywordSourceKind> = new Set([
  'title_extract',
  'description_extract',
  'category_extract',
  'attribute_extract',
]);

const RANKED_OBSERVED_SOURCE_KINDS: ReadonlySet<KeywordSourceKind> = new Set(['serp_observed']);

export interface ProductKeywordsTabProps {
  productId: string;
}

function formatTime(value: string | undefined): string {
  if (value === undefined || value === '') {
    return MISSING_VALUE;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function GroupSection({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-foreground">{title}</h3>
        <Badge variant="outline">{count}</Badge>
      </div>
      {children}
    </section>
  );
}

interface LinkedKeywordRowProps {
  insight: ProductKeywordInsight;
  pending: boolean;
  onConfirm: (keywordId: string) => void;
  onIgnore: (keywordId: string) => void;
}

function LinkedKeywordRow({ insight, pending, onConfirm, onIgnore }: LinkedKeywordRowProps) {
  const t = useT();
  const status = insight.status;
  const estimate = insight.latestEstimate;
  const readonlyAction = status !== 'proposed';
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">{insight.term}</span>
        {status === undefined ? null : (
          <Badge
            variant={
              status === 'confirmed' ? 'default' : status === 'ignored' ? 'outline' : 'secondary'
            }
          >
            {t(`keywords.productTab.status.${status}`)}
          </Badge>
        )}
        <Badge variant="outline">{t(`keywords.sourceKind.${insight.sourceKind}`)}</Badge>
        {insight.origin === undefined ? null : (
          <span className="text-xs text-muted-foreground">
            {t('keywords.productTab.originLabel')}:{' '}
            {t(`keywords.productTab.origin.${insight.origin}`)}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {insight.marketId === undefined ? null : (
          <span>
            {t('keywords.productTab.market')}: {insight.marketId}
          </span>
        )}
        {insight.confidence === undefined ? null : (
          <span>
            {t('keywords.productTab.confidence')}: {confidenceLabel(insight.confidence)}
          </span>
        )}
        <span>
          {t('keywords.productTab.latestSearchVolume')}:{' '}
          {insight.latestSearchVolume === undefined
            ? t('keywords.unmeasured')
            : insight.latestSearchVolume}
        </span>
        <span>
          {t('keywords.productTab.latestTrendIndex')}:{' '}
          {insight.latestTrendIndex === undefined
            ? t('keywords.unmeasured')
            : insight.latestTrendIndex}
        </span>
      </div>
      {estimate === undefined ? (
        <p className="text-xs text-muted-foreground">
          {t('keywords.productTab.latestEstimate')}: {t('keywords.unmeasured')}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-muted/50 px-2 py-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {t('keywords.productTab.latestEstimate')}: {estimate.value}
            {estimate.unit === undefined ? '' : ' ' + estimate.unit}
          </span>
          <span>{t('keywords.productTab.estimateSource', { sourceId: estimate.sourceId })}</span>
          <span>{t('keywords.productTab.estimateMethod', { method: estimate.method })}</span>
          <span>{t('keywords.productTab.estimateAttribution')}</span>
        </div>
      )}
      {readonlyAction ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending}
            aria-label={t('keywords.productTab.confirmAria', { term: insight.term })}
            onClick={() => {
              onConfirm(insight.keywordId);
            }}
          >
            {t('keywords.productTab.confirm')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending}
            aria-label={t('keywords.productTab.ignoreAria', { term: insight.term })}
            onClick={() => {
              onIgnore(insight.keywordId);
            }}
          >
            {t('keywords.productTab.ignore')}
          </Button>
        </div>
      )}
    </li>
  );
}

function ObservedKeywordRow({ observed }: { observed: ProductObservedKeyword }) {
  const t = useT();
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-foreground">{observed.term}</span>
          <Badge variant="outline">{t('keywords.sourceKind.serp_observed')}</Badge>
          {observed.marketId === undefined ? null : (
            <span className="text-xs text-muted-foreground">
              {t('keywords.productTab.market')}: {observed.marketId}
            </span>
          )}
        </div>
        {observed.latestEvidenceId === undefined ? null : (
          <EvidenceButton
            items={[{ evidenceId: observed.latestEvidenceId, context: observed.term }]}
          />
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <span>
          {t('keywords.productTab.bestRank')}: {observed.bestRank}
        </span>
        <span>
          {t('keywords.productTab.latestRank')}: {observed.latestRank}
        </span>
        <span>
          {t('keywords.productTab.appearances')}: {observed.appearances}
        </span>
        <span>
          {t('keywords.productTab.sponsoredAppearances')}: {observed.sponsoredAppearances}
        </span>
        <span>
          {t('keywords.productTab.lastSeenAt')}: {formatTime(observed.lastSeenAt)}
        </span>
        <span>
          {t('keywords.productTab.platforms')}:{' '}
          {observed.platforms.length === 0 ? MISSING_VALUE : observed.platforms.join(', ')}
        </span>
      </div>
    </li>
  );
}

/**
 * Product detail keywords tab: groups linked keywords by source kind, shows
 * rank observations and external metrics with attribution, and lets the user
 * extract candidates, confirm proposed links or ignore them.
 */
export function ProductKeywordsTab({ productId }: ProductKeywordsTabProps) {
  const t = useT();
  const queryClient = useQueryClient();
  const query = useBindingQuery(['keywords', 'getProductKeywords', { productId }], () =>
    KeywordsService.GetProductKeywords({ productId }),
  );
  const data: ProductKeywordsResult | undefined = query.data as unknown as
    | ProductKeywordsResult
    | undefined;
  const [extracting, setExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | undefined>(undefined);
  const [pendingKeywordId, setPendingKeywordId] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);

  const refreshKeywords = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['keywords', 'getProductKeywords'] });
    void queryClient.invalidateQueries({ queryKey: ['products', 'get'] });
    void query.refetch();
  };

  const extract = async (): Promise<void> => {
    setExtracting(true);
    setExtractError(undefined);
    try {
      await KeywordsService.ExtractProductKeywords({ productId });
      refreshKeywords();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : undefined;
      setExtractError(redactFailureReason(raw) ?? t('keywords.productTab.extractErrorFallback'));
    } finally {
      setExtracting(false);
    }
  };

  const updateLink = async (keywordId: string, action: 'confirm' | 'ignore'): Promise<void> => {
    setPendingKeywordId(keywordId);
    setActionError(undefined);
    try {
      if (action === 'confirm') {
        await ProductsService.UpdateProductKeywords({ productId, confirm: [keywordId] });
      } else {
        await ProductsService.UpdateProductKeywords({ productId, ignore: [keywordId] });
      }
      refreshKeywords();
    } catch (cause) {
      const raw = cause instanceof Error ? cause.message : undefined;
      setActionError(redactFailureReason(raw) ?? t('keywords.productTab.actionErrorFallback'));
    } finally {
      setPendingKeywordId(undefined);
    }
  };

  const insights = data?.keywords ?? [];
  const observed = data?.observed ?? [];
  const searchQueryKeywords = insights.filter((keyword) => keyword.sourceKind === 'search_query');
  const extractedKeywords = insights.filter((keyword) =>
    EXTRACTED_SOURCE_KINDS.has(keyword.sourceKind),
  );
  const serpLinkedKeywords = insights.filter((keyword) =>
    RANKED_OBSERVED_SOURCE_KINDS.has(keyword.sourceKind),
  );
  const otherKeywords = insights.filter(
    (keyword) =>
      keyword.sourceKind !== 'search_query' &&
      !EXTRACTED_SOURCE_KINDS.has(keyword.sourceKind) &&
      !RANKED_OBSERVED_SOURCE_KINDS.has(keyword.sourceKind),
  );

  const renderLinkedRow = (keyword: ProductKeywordInsight) => (
    <LinkedKeywordRow
      key={keyword.keywordId}
      insight={keyword}
      pending={pendingKeywordId === keyword.keywordId}
      onConfirm={(keywordId) => {
        void updateLink(keywordId, 'confirm');
      }}
      onIgnore={(keywordId) => {
        void updateLink(keywordId, 'ignore');
      }}
    />
  );

  const isEmpty = insights.length === 0 && observed.length === 0 && data !== undefined;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-base font-medium text-foreground">
            {t('keywords.productTab.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('keywords.productTab.description')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              void query.refetch();
            }}
          >
            <RefreshCw aria-hidden="true" />
            {t('keywords.productTab.refresh')}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={extracting}
            onClick={() => {
              void extract();
            }}
          >
            {extracting ? t('keywords.productTab.extracting') : t('keywords.productTab.extract')}
          </Button>
        </div>
      </div>

      {extractError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('keywords.productTab.extractErrorTitle')}</AlertTitle>
          <AlertDescription>{extractError}</AlertDescription>
        </Alert>
      )}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('keywords.productTab.actionErrorTitle')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {query.isLoading && data === undefined ? (
        <LoadingState label={t('keywords.productTab.loading')} rows={4} />
      ) : query.error !== null && query.error !== undefined ? (
        <EmptyState
          title={t('keywords.productTab.loadErrorTitle')}
          description={
            redactFailureReason(query.error.message) ?? t('keywords.productTab.loadErrorFallback')
          }
          action={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                void query.refetch();
              }}
            >
              {t('keywords.productTab.retry')}
            </Button>
          }
        />
      ) : data === undefined ? (
        <LoadingState label={t('keywords.productTab.loading')} rows={2} />
      ) : isEmpty ? (
        <EmptyState
          title={t('keywords.productTab.emptyTitle')}
          description={t('keywords.productTab.emptyDescription')}
        />
      ) : (
        <div className="flex flex-col gap-5">
          {searchQueryKeywords.length === 0 ? null : (
            <GroupSection
              title={t('keywords.productTab.group.search_query')}
              count={searchQueryKeywords.length}
            >
              <ul className="flex flex-col gap-2">{searchQueryKeywords.map(renderLinkedRow)}</ul>
            </GroupSection>
          )}

          {extractedKeywords.length === 0 ? null : (
            <GroupSection
              title={t('keywords.productTab.group.extracted')}
              count={extractedKeywords.length}
            >
              <ul className="flex flex-col gap-2">{extractedKeywords.map(renderLinkedRow)}</ul>
            </GroupSection>
          )}

          <GroupSection
            title={t('keywords.productTab.group.ranked')}
            count={observed.length + serpLinkedKeywords.length}
          >
            {observed.length === 0 && serpLinkedKeywords.length === 0 ? (
              <EmptyState title={t('keywords.productTab.ranked.empty')} className="py-6" />
            ) : (
              <ul className="flex flex-col gap-2">
                {observed.map((item) => (
                  <ObservedKeywordRow key={`observed:${item.keywordId}`} observed={item} />
                ))}
                {serpLinkedKeywords.map(renderLinkedRow)}
              </ul>
            )}
          </GroupSection>

          {otherKeywords.length === 0 ? null : (
            <GroupSection title={t('keywords.productTab.group.other')} count={otherKeywords.length}>
              <ul className="flex flex-col gap-2">{otherKeywords.map(renderLinkedRow)}</ul>
            </GroupSection>
          )}
        </div>
      )}
    </div>
  );
}
