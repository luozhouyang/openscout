import type {
  ProductDecision,
  ProductListing,
  ProductRecord,
  ProductStatus,
  ProductSummary,
} from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button, buttonVariants } from '@openscout/ui/components/button';
import { Card, CardContent } from '@openscout/ui/components/card';
import { ArrowLeft, CircleAlert, GitCompareArrows, ImageOff, ListChecks } from 'lucide-react';
import { useState } from 'react';

import { ProductsService } from '../../lib/bindings';
import { SelectField } from '../../components/select-field';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { MISSING_VALUE, confidenceLabel, formatMargin, formatPriceRanges } from './format';
import { PageHeader } from '../../components/page-header';

const STATUSES: readonly ProductStatus[] = ['provisional', 'confirmed', 'archived'];
const DECISIONS: readonly ProductDecision[] = ['undecided', 'watch', 'pursue', 'reject'];

export interface ProductDetailHeaderProps {
  product: ProductRecord;
  /** Aggregated row projection used by the workspace hero metrics. */
  summary?: ProductSummary | undefined;
  /** Listings are used as a fallback for the hero image and platform chips. */
  listings?: readonly ProductListing[] | undefined;
  /** Called after the product record changes so the page can refetch. */
  onChanged?: (() => void) | undefined;
}

/**
 * Product workspace hero: identity, saved metrics, decision/status controls and
 * navigation into comparison, tracking and merge flows. Every figure comes
 * from the persisted product details; absent values stay an explicit dash.
 */
export function ProductDetailHeader({
  product,
  summary,
  listings = [],
  onChanged,
}: ProductDetailHeaderProps) {
  const t = useT();
  const [pending, setPending] = useState<'status' | 'decision' | 'archive' | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [archived, setArchived] = useState(false);
  // Archived products are read-only; the service rejects every update.
  const readOnly = product.status === 'archived';

  const update = (
    kind: 'status' | 'decision',
    input: { status: ProductStatus } | { decision: ProductDecision },
  ): void => {
    setPending(kind);
    setError(undefined);
    void (async () => {
      try {
        await ProductsService.UpdateProduct({ id: product.id, ...input });
        onChanged?.();
      } catch (cause) {
        const fallback = t('products.detail.header.saveError');
        setError(
          redactFailureReason(cause instanceof Error ? cause.message : undefined) ?? fallback,
        );
      } finally {
        setPending(undefined);
      }
    })();
  };

  const archive = (): void => {
    setPending('archive');
    setError(undefined);
    void (async () => {
      try {
        await ProductsService.ArchiveProduct({ id: product.id });
        setArchived(true);
        onChanged?.();
      } catch (cause) {
        const fallback = t('products.detail.header.archiveError');
        setError(
          redactFailureReason(cause instanceof Error ? cause.message : undefined) ?? fallback,
        );
      } finally {
        setPending(undefined);
      }
    })();
  };

  const imageUrl =
    summary?.thumbnailUrl ??
    listings.flatMap((listing) => listing.imageUrls).find((url) => url.length > 0);
  const platformNames =
    summary !== undefined && summary.platforms.length > 0
      ? summary.platforms
      : [...new Set(listings.map((listing) => listing.platformId))];
  const listingCount = summary?.listingCount ?? listings.length;
  const priceLabel = formatPriceRanges(summary?.priceRanges ?? [], {
    mixed: t('products.price.mixed'),
    missing: t('products.detail.hero.noPrice'),
  });
  const metrics: readonly { label: string; value: string | number }[] = [
    {
      label: t('products.detail.hero.opportunityScore'),
      value: summary?.opportunityScore ?? MISSING_VALUE,
    },
    {
      label: t('products.detail.hero.profitMargin'),
      value: formatMargin(summary?.profitMargin),
    },
    {
      label: t('products.detail.hero.reviews'),
      value: summary?.reviewCount ?? MISSING_VALUE,
    },
    {
      label: t('products.detail.hero.rating'),
      value:
        summary?.averageRating === undefined ? MISSING_VALUE : summary.averageRating.toFixed(1),
    },
    {
      label: t('products.detail.hero.reviewCoverage'),
      value: confidenceLabel(summary?.reviewCoverage),
    },
    {
      label: t('products.detail.hero.priceRange'),
      value: priceLabel,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title={product.canonicalName}
        titleClassName="line-clamp-2 break-words"
        eyebrow={t(`products.status.${product.status}`)}
        leading={
          <a
            className={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
            href="#/products"
            aria-label={t('products.detail.back')}
          >
            <ArrowLeft aria-hidden="true" />
          </a>
        }
        actions={
          <>
            <a
              className={buttonVariants({ variant: 'outline', size: 'sm' })}
              href={`#/compare?ids=${encodeURIComponent(product.id)}`}
            >
              <GitCompareArrows aria-hidden="true" />
              {t('products.detail.header.compare')}
            </a>
            {product.decision === 'watch' || product.decision === 'pursue' ? (
              <a
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                href={`#/tracking?stage=${product.decision}`}
              >
                {t('products.detail.header.openTracking')}
              </a>
            ) : null}
            {readOnly ? (
              <span
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                aria-disabled="true"
                title={t('products.detail.header.mergeHint')}
              >
                {t('products.detail.header.merge')}
              </span>
            ) : (
              <a
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
                href="#/products"
                title={t('products.detail.header.mergeHint')}
              >
                {t('products.detail.header.merge')}
              </a>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending === 'archive' || readOnly}
              onClick={archive}
            >
              {pending === 'archive'
                ? t('products.detail.header.archiving')
                : t('products.detail.header.archive')}
            </Button>
          </>
        }
      />

      <Card size="sm" className="overflow-hidden">
        <CardContent className="grid gap-5 p-4 sm:grid-cols-[auto_1fr] sm:p-5">
          <div className="flex size-24 items-center justify-center overflow-hidden rounded-xl border border-border bg-muted text-muted-foreground">
            {imageUrl === undefined ? (
              <div className="flex flex-col items-center gap-1">
                <ImageOff aria-hidden="true" className="size-6" />
                <span className="text-[10px]">{t('products.detail.hero.noImage')}</span>
              </div>
            ) : (
              <img
                src={imageUrl}
                alt=""
                className="size-full object-cover"
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
              />
            )}
          </div>

          <div className="flex min-w-0 flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                <ListChecks aria-hidden="true" className="mr-1 size-3" />
                {t('products.platform.listingCount', { count: listingCount })}
              </Badge>
              {platformNames.length === 0 ? (
                <span className="text-xs text-muted-foreground">{MISSING_VALUE}</span>
              ) : (
                platformNames.map((platform) => (
                  <Badge key={platform} variant="outline">
                    {platform}
                  </Badge>
                ))
              )}
              {product.description === undefined || product.description.trim() === '' ? null : (
                <span className="line-clamp-1 text-xs text-muted-foreground">
                  {product.description}
                </span>
              )}
            </div>

            <dl
              aria-label={t('products.detail.hero.metricsAria')}
              className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6"
            >
              {metrics.map((metric) => (
                <div
                  key={metric.label}
                  className="flex min-w-0 flex-col rounded-lg border border-border bg-background/60 px-3 py-2"
                >
                  <dt className="truncate text-[11px] font-medium text-muted-foreground">
                    {metric.label}
                  </dt>
                  <dd className="truncate text-sm font-semibold tabular-nums text-foreground">
                    {metric.value}
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,2fr)]">
        <SelectField
          id="product-status"
          label={t('products.detail.header.status')}
          value={product.status}
          disabled={readOnly || pending === 'status'}
          className="w-full"
          options={STATUSES.map((status) => ({
            value: status,
            label: t(`products.status.${status}`),
          }))}
          onValueChange={(status) => {
            update('status', { status: status as ProductStatus });
          }}
          hint={t('products.detail.header.statusHelp')}
          hintId="product-status-help"
        />
        <SelectField
          id="product-decision"
          label={t('products.detail.header.decision')}
          value={product.decision}
          disabled={readOnly || pending === 'decision'}
          className="w-full"
          options={DECISIONS.map((decision) => ({
            value: decision,
            label: t(`products.decision.${decision}`),
          }))}
          onValueChange={(decision) => {
            update('decision', { decision: decision as ProductDecision });
          }}
          hint={t('products.detail.header.decisionHelp')}
          hintId="product-decision-help"
        />
        <p className="pt-1 text-xs leading-5 text-muted-foreground">
          {t('products.detail.header.mergeHint')}
        </p>
      </div>

      {archived ? (
        <Alert>
          <AlertTitle>{t('products.detail.header.archived')}</AlertTitle>
        </Alert>
      ) : null}

      {error === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('products.detail.header.saveError')}</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
    </div>
  );
}
