import type {
  ComparisonResult,
  ProductComparisonItem,
  ProductDecision,
} from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';

import { useT } from '../../i18n';
import { MISSING_VALUE, formatPercent, formatPriceRanges } from '../products/format';
import { dimensionLabel, formatComparisonScore, warningLabel } from './format';

const DECISIONS: readonly ProductDecision[] = ['watch', 'pursue', 'reject'];

type BadgeVariant = 'default' | 'secondary' | 'destructive' | 'outline' | 'ghost';

const DECISION_VARIANTS: Record<ProductDecision, BadgeVariant> = {
  undecided: 'ghost',
  watch: 'outline',
  pursue: 'default',
  reject: 'destructive',
};

const STATUS_VARIANT: Record<ProductComparisonItem['status'], BadgeVariant> = {
  provisional: 'outline',
  confirmed: 'secondary',
  archived: 'ghost',
};

export interface ComparisonTableProps {
  result: ComparisonResult;
  /** `${productId}:${decision}` while a decision write is in flight. */
  pendingDecision?: string | undefined;
  onSetDecision: (productId: string, decision: ProductDecision) => void;
}

function OpportunityCell({ item }: { item: ProductComparisonItem }) {
  const t = useT();
  const unavailable =
    item.opportunityScore === undefined &&
    item.coverage === undefined &&
    item.confidence === undefined;
  const noOpportunity = item.opportunityId === undefined;
  if (unavailable && noOpportunity && item.missingDimensions.length === 0) {
    return <span className="text-muted-foreground">{MISSING_VALUE}</span>;
  }
  const missing = item.missingDimensions.map((dimension) => dimensionLabel(t, dimension));
  return (
    <div className="flex flex-col gap-1 text-xs">
      {item.opportunityName === undefined ? null : (
        <span className="text-sm font-medium">{item.opportunityName}</span>
      )}
      {item.opportunityScore === undefined ? null : (
        <span>
          {t('comparison.table.opportunityScore', {
            score: formatComparisonScore(item.opportunityScore),
          })}
        </span>
      )}
      {item.coverage === undefined && item.confidence === undefined ? null : (
        <span className="text-muted-foreground">
          {t('comparison.table.opportunityBreakdown', {
            coverage: item.coverage === undefined ? MISSING_VALUE : formatPercent(item.coverage),
            confidence:
              item.confidence === undefined ? MISSING_VALUE : formatPercent(item.confidence),
          })}
        </span>
      )}
      {missing.length === 0 ? null : (
        <span className="text-muted-foreground">
          {t('comparison.table.opportunityMissing', { dimensions: missing.join(', ') })}
        </span>
      )}
      {unavailable && !noOpportunity ? (
        <span className="text-muted-foreground">
          {t('comparison.table.opportunityUnavailable')}
        </span>
      ) : null}
    </div>
  );
}

function ProfitCell({ item }: { item: ProductComparisonItem }) {
  const t = useT();
  const profit = item.profit;
  if (profit === undefined) {
    return <span className="text-muted-foreground">{MISSING_VALUE}</span>;
  }
  return (
    <div className="flex flex-col gap-1 text-xs">
      <span className="text-sm font-medium">
        {t('comparison.table.profitNetMargin', { value: formatPercent(profit.netMargin) })}
      </span>
      <span>
        {t('comparison.table.profitGrossMargin', { value: formatPercent(profit.grossMargin) })}
      </span>
      <span>
        {t('comparison.table.profitNetProfit', {
          currency: profit.currency,
          value: profit.netProfit.toFixed(2),
        })}
      </span>
      <span className="text-muted-foreground">
        {t('comparison.table.profitScenario', { name: profit.scenarioName })}
      </span>
    </div>
  );
}

/**
 * Side-by-side deterministic comparison table. Every value comes from the
 * comparison result or stays an honest missing marker; decisions write back
 * through ProductsService.UpdateProduct and never persist a comparison row.
 */
export function ComparisonTable({ result, pendingDecision, onSetDecision }: ComparisonTableProps) {
  const t = useT();

  return (
    <div className="overflow-x-auto rounded-lg border border-border">
      <Table aria-label={t('comparison.table.aria')}>
        <TableHeader>
          <TableRow>
            <TableHead className="min-w-36">{t('comparison.table.metric')}</TableHead>
            {result.items.map((item) => (
              <TableHead key={item.product.id} className="min-w-48">
                <a
                  href={`#/products/${item.product.id}`}
                  className="font-medium underline-offset-3 hover:underline"
                >
                  {item.product.canonicalName}
                </a>
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableCell className="text-muted-foreground">{t('comparison.table.product')}</TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                <a
                  href={`#/products/${item.product.id}`}
                  aria-label={t('comparison.table.workspaceAria', {
                    name: item.product.canonicalName,
                  })}
                  className="text-sm underline underline-offset-3"
                >
                  {t('comparison.table.workspace')}
                </a>
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">{t('comparison.table.status')}</TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                <Badge variant={STATUS_VARIANT[item.status]}>
                  {t(`products.status.${item.status}`)}
                </Badge>
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">
              {t('comparison.table.decision')}
            </TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                <Badge variant={DECISION_VARIANTS[item.decision]}>
                  {t(`products.decision.${item.decision}`)}
                </Badge>
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">
              {t('comparison.table.listings')}
            </TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                <div className="flex flex-col gap-1 text-sm">
                  <span>{t('comparison.table.listingCount', { count: item.listingCount })}</span>
                  <span className="text-xs text-muted-foreground">
                    {item.platforms.length === 0
                      ? MISSING_VALUE
                      : t('comparison.table.platforms', {
                          platforms: item.platforms.join(', '),
                        })}
                  </span>
                </div>
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">{t('comparison.table.price')}</TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id} className="text-sm">
                {formatPriceRanges(item.priceRanges, {
                  mixed: t('products.price.mixed'),
                  missing: t('comparison.table.priceMissing'),
                })}
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">{t('comparison.table.reviews')}</TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                {item.reviewCount === undefined ? (
                  <span className="text-muted-foreground">{MISSING_VALUE}</span>
                ) : (
                  <div className="flex flex-col gap-1 text-xs">
                    <span className="text-sm">
                      {t('comparison.table.reviewCount', { count: item.reviewCount })}
                    </span>
                    <span className="text-muted-foreground">
                      {t('comparison.table.reviewCoverage', {
                        percent: formatPercent(item.reviewCoverage),
                      })}
                    </span>
                  </div>
                )}
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">
              {t('comparison.table.opportunity')}
            </TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                <OpportunityCell item={item} />
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">{t('comparison.table.profit')}</TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                <ProfitCell item={item} />
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">
              {t('comparison.table.evidence')}
            </TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id} className="text-sm">
                {t('comparison.table.evidenceCount', { count: item.evidenceCount })}
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">
              {t('comparison.table.warnings')}
            </TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                {item.warnings.length === 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {t('comparison.table.noWarnings')}
                  </span>
                ) : (
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-xs">
                    {item.warnings.map((warning) => (
                      <li key={warning.code}>{warningLabel(t, warning)}</li>
                    ))}
                  </ul>
                )}
              </TableCell>
            ))}
          </TableRow>

          <TableRow>
            <TableCell className="text-muted-foreground">{t('comparison.table.actions')}</TableCell>
            {result.items.map((item) => (
              <TableCell key={item.product.id}>
                {item.status === 'archived' ? (
                  <p className="text-xs text-muted-foreground">{t('comparison.table.archived')}</p>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {DECISIONS.map((decision) => {
                      const key = `${item.product.id}:${decision}`;
                      const pending = pendingDecision === key;
                      const decisionLabel = t(`products.decision.${decision}`);
                      return (
                        <Button
                          key={decision}
                          type="button"
                          size="sm"
                          variant={item.decision === decision ? 'default' : 'outline'}
                          disabled={pendingDecision !== undefined}
                          aria-label={t('comparison.table.setDecisionAria', {
                            name: item.product.canonicalName,
                            decision: decisionLabel,
                          })}
                          onClick={() => {
                            onSetDecision(item.product.id, decision);
                          }}
                        >
                          {pending ? t('comparison.table.saving') : decisionLabel}
                        </Button>
                      );
                    })}
                  </div>
                )}
              </TableCell>
            ))}
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}
