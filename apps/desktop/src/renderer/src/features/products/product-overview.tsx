import type { ListingSellerSummary, ProductDetail } from '@product-scout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@product-scout/ui/components/alert';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Input } from '@product-scout/ui/components/input';
import { Label } from '@product-scout/ui/components/label';
import { Textarea } from '@product-scout/ui/components/textarea';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { useEffect, useState } from 'react';

import { ANALYSIS_WARNING_KEYS } from './analysis/analysis-ui';
import { redactFailureReason } from '../../components/task-diagnostics';
import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';
import { MISSING_VALUE, formatDate } from './format';
import { ProductListingsTable } from './product-listings-table';

export interface ProductOverviewProps {
  detail: ProductDetail;
  /** Called after an edit so the page refetches the product detail. */
  onChanged?: (() => void) | undefined;
  onOpenSeller?: ((seller: ListingSellerSummary) => void) | undefined;
}

function confidenceLabel(value: number | undefined): string {
  return value === undefined ? MISSING_VALUE : `${Math.round(value * 100)}%`;
}

function summaryLine(parts: readonly (string | undefined)[]): string {
  return parts.filter((part): part is string => part !== undefined && part !== '').join(' · ');
}

/**
 * Overview tab: editable product details, the product's own listings, and the
 * linked keywords, competitors and opportunities. Links confirm what the read
 * model knows; confirming or adding links belongs to the merge/analysis layer.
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
        await invokeIpc('products.update', {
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

  return (
    <div className="flex flex-col gap-6">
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
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.overview.keywords.title')}</CardTitle>
            <CardDescription>
              {detail.keywords.length === 0
                ? t('products.detail.overview.keywords.empty')
                : t('products.detail.overview.keywords.count', { count: detail.keywords.length })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {detail.keywords.length === 0 ? (
              <p className="text-sm text-muted-foreground">{MISSING_VALUE}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {detail.keywords.map((keyword) => (
                  <li key={keyword.keywordId} className="flex flex-wrap items-center gap-2">
                    <span className="text-sm text-foreground">{keyword.term}</span>
                    <Badge variant="outline">{keyword.origin}</Badge>
                    <Badge variant={keyword.status === 'confirmed' ? 'default' : 'secondary'}>
                      {keyword.status}
                    </Badge>
                    <span className="text-xs text-muted-foreground">
                      {t('products.detail.overview.confidence')}:{' '}
                      {confidenceLabel(keyword.confidence)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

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
                    <Badge variant="outline">{competitor.platform}</Badge>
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

        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('products.detail.overview.opportunities.title')}</CardTitle>
            <CardDescription>
              {detail.opportunities.length === 0
                ? t('products.detail.overview.opportunities.empty')
                : t('products.detail.overview.opportunities.count', {
                    count: detail.opportunities.length,
                  })}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {detail.opportunities.length === 0 ? (
              <p className="text-sm text-muted-foreground">{MISSING_VALUE}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {detail.opportunities.map((opportunity) => (
                  <li key={opportunity.opportunityId} className="flex flex-col gap-1">
                    <a
                      className="text-sm underline underline-offset-3"
                      href="#/discovery/opportunities"
                    >
                      {opportunity.name}
                    </a>
                    <span className="text-xs text-muted-foreground">
                      {summaryLine([
                        `${t('products.detail.overview.score')}: ${
                          opportunity.score === undefined
                            ? MISSING_VALUE
                            : Math.round(opportunity.score)
                        }`,
                        opportunity.status,
                        opportunity.origin,
                      ])}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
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
