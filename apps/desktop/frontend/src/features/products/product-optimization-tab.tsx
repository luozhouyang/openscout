import type { ListingOptimizationResult, PricingIntelligenceResult } from '@openscout/contracts';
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { CircleAlert } from 'lucide-react';

import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { ProductIntelligenceService } from '../../lib/bindings';

function formatPrice(value: number | undefined, currency: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return `${value.toFixed(2)}${currency === undefined || currency === '' ? '' : ` ${currency}`}`;
}

export interface ProductOptimizationTabProps {
  productId: string;
}

/** Deterministic listing audit plus local pricing sample comparison. */
export function ProductOptimizationTab({ productId }: ProductOptimizationTabProps) {
  const t = useT();
  const auditInput = { productId };
  const pricingInput = { productId };
  const audit = useBindingQuery(['productIntelligence', 'audit', auditInput], () =>
    ProductIntelligenceService.AnalyzeListing(auditInput),
  );
  const pricing = useBindingQuery(['productIntelligence', 'pricing', pricingInput], () =>
    ProductIntelligenceService.GetPricingIntelligence(pricingInput),
  );
  const auditData = audit.data as unknown as ListingOptimizationResult | undefined;
  const pricingData = pricing.data as unknown as PricingIntelligenceResult | undefined;
  const fieldLabel = (field: string): string => {
    const key = `products.detail.optimization.field.${field}`;
    const value = t(key);
    return value === key ? field : value;
  };
  const severityLabel = (severity: string): string => {
    const key = `products.detail.optimization.severity.${severity}`;
    const value = t(key);
    return value === key ? severity : value;
  };
  return (
    <div className="flex flex-col gap-4">
      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.detail.optimization.auditTitle')}</CardTitle>
          <CardDescription>{t('products.detail.optimization.auditDescription')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {audit.isLoading && auditData === undefined ? (
            <p className="text-sm text-muted-foreground">
              {t('products.detail.optimization.loading')}
            </p>
          ) : audit.error !== null && audit.error !== undefined ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('products.detail.optimization.loadError')}</AlertTitle>
              <AlertDescription>
                {audit.error instanceof Error && audit.error.message !== ''
                  ? audit.error.message
                  : t('products.detail.optimization.loadError')}
              </AlertDescription>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void audit.refetch()}
              >
                {t('products.detail.optimization.retry')}
              </Button>
            </Alert>
          ) : auditData === undefined ? null : auditData.status === 'insufficient_data' ? (
            <Alert>
              <AlertTitle>{t('products.detail.optimization.insufficient')}</AlertTitle>
              <AlertDescription>
                {auditData.issues.map((issue) => issue.message).join(' ')}
              </AlertDescription>
            </Alert>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Badge variant="outline">
                  {t('products.detail.optimization.metrics.titleLength')}:{' '}
                  {auditData.metrics.titleLength}
                </Badge>
                <Badge variant="outline">
                  {t('products.detail.optimization.metrics.descriptionLength')}:{' '}
                  {auditData.metrics.descriptionLength}
                </Badge>
                <Badge variant="outline">
                  {t('products.detail.optimization.metrics.images')}: {auditData.metrics.imageCount}
                </Badge>
                <Badge variant="outline">
                  {t('products.detail.optimization.metrics.attributes')}:{' '}
                  {auditData.metrics.attributeCount}
                </Badge>
                <Badge variant="secondary">
                  {t('products.detail.optimization.metrics.linkedKeywords')}:{' '}
                  {auditData.metrics.linkedKeywordCount}
                </Badge>
                <Badge variant="secondary">
                  {t('products.detail.optimization.metrics.coveredKeywords')}:{' '}
                  {auditData.metrics.coveredKeywordCount}
                </Badge>
              </div>
              {auditData.metrics.missingKeywords.length === 0 ? null : (
                <p className="text-xs text-muted-foreground">
                  {t('products.detail.optimization.metrics.missingKeywords')}:{' '}
                  {auditData.metrics.missingKeywords.join(', ')}
                </p>
              )}
              {auditData.issues.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('products.detail.optimization.issues.empty')}
                </p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {auditData.issues.map((issue, index) => (
                    <li
                      key={`${issue.code}:${index}`}
                      className="rounded-md border border-border p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge
                          variant={
                            issue.severity === 'critical'
                              ? 'destructive'
                              : issue.severity === 'warning'
                                ? 'secondary'
                                : 'outline'
                          }
                        >
                          {severityLabel(issue.severity)}
                        </Badge>
                        <span className="text-xs text-muted-foreground">
                          {fieldLabel(issue.field)}
                        </span>
                      </div>
                      <p className="mt-1 text-sm">{issue.message}</p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {t('products.detail.optimization.recommendation', {
                          text: issue.recommendation,
                        })}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </CardContent>
      </Card>

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('products.detail.pricing.title')}</CardTitle>
          <CardDescription>{t('products.detail.pricing.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {pricing.isLoading && pricingData === undefined ? (
            <p className="text-sm text-muted-foreground">
              {t('products.detail.optimization.loading')}
            </p>
          ) : pricing.error !== null && pricing.error !== undefined ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('products.detail.optimization.loadError')}</AlertTitle>
              <AlertDescription>
                {pricing.error instanceof Error && pricing.error.message !== ''
                  ? pricing.error.message
                  : t('products.detail.optimization.loadError')}
              </AlertDescription>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void pricing.refetch()}
              >
                {t('products.detail.optimization.retry')}
              </Button>
            </Alert>
          ) : pricingData === undefined ? null : (
            <>
              <div className="flex flex-wrap gap-2">
                <Badge variant="secondary">
                  {t('products.detail.pricing.ownPrices')}:{' '}
                  {pricingData.ownPrices.length === 0
                    ? t('products.detail.pricing.unavailable')
                    : pricingData.ownPrices
                        .map(
                          (item) =>
                            formatPrice(item.price, item.currency) ??
                            t('products.detail.pricing.unavailable'),
                        )
                        .join(', ')}
                </Badge>
                <Badge variant="outline">
                  {t('products.detail.pricing.average')}:{' '}
                  {formatPrice(pricingData.marketAveragePrice, pricingData.currency) ??
                    t('products.detail.pricing.unavailable')}
                </Badge>
                <Badge variant="outline">
                  {t('products.detail.pricing.range')}:{' '}
                  {pricingData.marketPriceMin === undefined ||
                  pricingData.marketPriceMax === undefined
                    ? t('products.detail.pricing.unavailable')
                    : `${pricingData.marketPriceMin.toFixed(2)} – ${pricingData.marketPriceMax.toFixed(2)} ${
                        pricingData.currency ?? ''
                      }`}
                </Badge>
                <Badge variant="outline">
                  {t('products.detail.pricing.position')}:{' '}
                  {t(`products.detail.pricing.position.${pricingData.position}`)}
                </Badge>
              </div>
              {pricingData.warnings.length === 0 ? null : (
                <p className="text-xs text-muted-foreground">{pricingData.warnings.join(' · ')}</p>
              )}
              {pricingData.competitors.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('products.detail.pricing.empty')}
                </p>
              ) : (
                <div className="overflow-x-auto rounded-lg border border-border">
                  <Table aria-label={t('products.detail.pricing.competitors')}>
                    <TableHeader>
                      <TableRow>
                        <TableHead>{t('products.detail.pricing.listing')}</TableHead>
                        <TableHead>{t('products.detail.pricing.price')}</TableHead>
                        <TableHead>{t('products.detail.pricing.platform')}</TableHead>
                        <TableHead>{t('products.detail.pricing.seller')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pricingData.competitors.map((item) => (
                        <TableRow key={item.listingId}>
                          <TableCell className="whitespace-normal">{item.title}</TableCell>
                          <TableCell>{formatPrice(item.price, item.currency)}</TableCell>
                          <TableCell>{item.platformId}</TableCell>
                          <TableCell>
                            {item.sellerName ??
                              item.sellerId ??
                              t('products.detail.pricing.unavailable')}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
