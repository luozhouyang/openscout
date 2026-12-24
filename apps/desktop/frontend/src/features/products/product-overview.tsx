import { ProductsService } from '../../lib/bindings';
import type { ListingSellerSummary, ProductDetail } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import { Textarea } from '@openscout/ui/components/textarea';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';

import { ANALYSIS_WARNING_KEYS } from './analysis/analysis-ui';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';

import { MISSING_VALUE, confidenceLabel, formatDate, formatMargin } from './format';
import { KeywordLinksCard } from './keyword-links-card';
import { OpportunityLinksCard } from './opportunity-links-card';
import { ProductListingsTable } from './product-listings-table';

export interface ProductOverviewProps {
  detail: ProductDetail;
  /** Called after an edit so the page refetches the product detail. */
  onChanged?: (() => void) | undefined;
  onOpenSeller?: ((seller: ListingSellerSummary) => void) | undefined;
}

/**
 * Overview tab: editable product details, the product's own listings, and the
 * linked keywords, competitors and opportunities. Keyword and opportunity
 * links are editable here; competitors stay read-only until their confirmation
 * flow lands.
 */
export function ProductOverview({ detail, onChanged, onOpenSeller }: ProductOverviewProps) {
  const t = useT();
  const { product } = detail;
  // Archived products are read-only; the service rejects every update.
  const readOnly = product.status === 'archived';
  const [name, setName] = useState(product.canonicalName);
  const [description, setDescription] = useState(product.description ?? '');
  const [notes, setNotes] = useState(product.notes ?? '');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    setName(product.canonicalName);
    setDescription(product.description ?? '');
    setNotes(product.notes ?? '');
  }, [product.canonicalName, product.description, product.notes]);

  const save = (): void => {
    const trimmedName = name.trim();
    if (trimmedName === '') {
      return;
    }
    setSaving(true);
    setSaved(false);
    setError(undefined);
    const trimmedDescription = description.trim();
    const trimmedNotes = notes.trim();
    void (async () => {
      try {
        await ProductsService.UpdateProduct({
          id: product.id,
          canonicalName: trimmedName,
          description: trimmedDescription === '' ? null : trimmedDescription,
          notes: trimmedNotes === '' ? null : trimmedNotes,
        });
        setSaved(true);
        onChanged?.();
      } catch (cause) {
        const fallback = t('products.detail.header.saveError');
        setError(
          redactFailureReason(cause instanceof Error ? cause.message : undefined) ?? fallback,
        );
      } finally {
        setSaving(false);
      }
    })();
  };

  const snapshotMetrics: readonly { label: string; value: string | number }[] = [
    {
      label: t('products.detail.hero.opportunityScore'),
      value: detail.summary.opportunityScore ?? MISSING_VALUE,
    },
    {
      label: t('products.detail.hero.profitMargin'),
      value: formatMargin(detail.summary.profitMargin),
    },
    {
      label: t('products.detail.hero.listings'),
      value: detail.summary.listingCount,
    },
    {
      label: t('products.detail.hero.reviews'),
      value: detail.summary.reviewCount ?? MISSING_VALUE,
    },
    {
      label: t('products.detail.hero.rating'),
      value:
        detail.summary.averageRating === undefined
          ? MISSING_VALUE
          : detail.summary.averageRating.toFixed(1),
    },
    {
      label: t('products.detail.hero.reviewCoverage'),
      value: confidenceLabel(detail.summary.reviewCoverage),
    },
    {
      label: t('products.detail.overview.snapshot.evidence'),
      value: detail.evidenceIds.length,
    },
    {
      label: t('products.detail.overview.snapshot.warnings'),
      value: detail.warnings.length,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.detail.overview.snapshot.title')}</CardTitle>
          <CardDescription>{t('products.detail.overview.snapshot.description')}</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
            {snapshotMetrics.map((metric) => (
              <div
                key={metric.label}
                className="flex flex-col gap-1 rounded-lg border border-border bg-background/60 px-3 py-2"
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
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t('products.detail.header.details')}</CardTitle>
          <CardDescription>{t('products.detail.header.detailsDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="product-detail-name">{t('products.detail.header.name')}</Label>
            <Input
              id="product-detail-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="product-detail-description">
              {t('products.detail.header.description')}
            </Label>
            <Textarea
              id="product-detail-description"
              value={description}
              disabled={readOnly}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="product-detail-notes">{t('products.detail.header.notes')}</Label>
            <Textarea
              id="product-detail-notes"
              value={notes}
              disabled={readOnly}
              onChange={(event) => setNotes(event.target.value)}
            />
          </div>
          <div>
            <Button
              type="button"
              disabled={readOnly || saving || name.trim() === ''}
              onClick={save}
            >
              {saving ? t('products.detail.header.saving') : t('products.detail.header.save')}
            </Button>
          </div>

          {saved ? (
            <Alert>
              <CircleCheck />
              <AlertTitle>{t('products.detail.header.saved')}</AlertTitle>
            </Alert>
          ) : null}

          {error === undefined ? null : (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('products.detail.header.saveError')}</AlertTitle>
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <ProductListingsTable
        productId={product.id}
        listings={detail.listings}
        onChanged={onChanged}
        onOpenSeller={onOpenSeller}
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <KeywordLinksCard
          productId={product.id}
          keywords={detail.keywords}
          readOnly={readOnly}
          onChanged={onChanged}
        />

        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.overview.competitors.title')}</CardTitle>
            <CardDescription>
              {detail.competitors.length === 0
                ? t('products.detail.overview.competitors.empty')
                : t('products.detail.overview.competitors.count', {
                    count: detail.competitors.length,
                  })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {detail.competitors.length === 0 ? (
              <p className="text-sm text-muted-foreground">{MISSING_VALUE}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {detail.competitors.map((competitor) => (
                  <li key={competitor.listingId} className="flex flex-wrap items-center gap-2">
                    <a
                      className="text-sm underline underline-offset-3"
                      href={competitor.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {competitor.title}
                    </a>
                    <Badge variant="outline">{competitor.platformId}</Badge>
                    <span className="text-xs text-muted-foreground">
                      {t('products.detail.overview.confidence')}:{' '}
                      {confidenceLabel(competitor.confidence)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <OpportunityLinksCard
          productId={product.id}
          opportunities={detail.opportunities}
          readOnly={readOnly}
          onChanged={onChanged}
        />
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.detail.overview.warnings.title')}</CardTitle>
          <CardDescription>
            {detail.warnings.length === 0
              ? t('products.detail.overview.warnings.empty')
              : t('products.detail.overview.warnings.count', { count: detail.warnings.length })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {detail.warnings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{MISSING_VALUE}</p>
          ) : (
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
              {detail.warnings.map((warning, index) => {
                const key = ANALYSIS_WARNING_KEYS[warning];
                return <li key={`${index}:${warning}`}>{key === undefined ? warning : t(key)}</li>;
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      <section className="flex flex-col gap-1 rounded-lg border border-dashed border-border px-4 py-3">
        <h2 className="text-sm font-medium text-foreground">
          {t('products.detail.overview.firstSeen.title')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('products.detail.overview.firstSeen.description', {
            firstSeen: formatDate(detail.summary.firstSeenAt),
            lastSeen: formatDate(detail.summary.lastSeenAt),
          })}
        </p>
      </section>
    </div>
  );
}
