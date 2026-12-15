import { Badge } from '@product-scout/ui/components/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@product-scout/ui/components/table';
import type {
  Opportunity,
  OpportunityDimensions,
  OpportunityScore,
} from '@product-scout/contracts';
import type { ReactNode } from 'react';

import { EmptyState } from '../../components/empty-state';
import { useT } from '../../i18n';

const DEFAULT_MISSING_LABEL = '数据不足';

const DIMENSION_COLUMNS: readonly {
  key: keyof OpportunityDimensions;
  labelKey: string;
}[] = [
  { key: 'demand', labelKey: 'discovery.dimension.demand' },
  { key: 'growth', labelKey: 'discovery.dimension.growth' },
  { key: 'competition', labelKey: 'discovery.dimension.competition' },
  { key: 'profitability', labelKey: 'discovery.dimension.profitability' },
];

export interface OpportunityTableProps {
  opportunities: readonly Opportunity[];
  /** Latest persisted scores, keyed by opportunity id. */
  scoreByOpportunityId?: Readonly<Record<string, OpportunityScore | undefined>> | undefined;
  selectedId?: string | undefined;
  onSelect?: ((opportunity: Opportunity) => void) | undefined;
  emptyTitle?: string | undefined;
  emptyDescription?: string | undefined;
  emptyAction?: ReactNode | undefined;
}

/** A score cell, or the explicit missing-data marker; never a zero stand-in. */
export function formatScoreValue(
  score: number | undefined,
  status: OpportunityScore['status'] | undefined,
  missingLabel: string = DEFAULT_MISSING_LABEL,
): string {
  if (status === 'insufficient_data' || score === undefined) {
    return missingLabel;
  }
  return `${Math.round(score)}`;
}

export function formatConfidenceValue(
  confidence: number | undefined,
  missingLabel: string = DEFAULT_MISSING_LABEL,
): string {
  if (confidence === undefined || !Number.isFinite(confidence) || confidence < 0) {
    return missingLabel;
  }
  const percent = confidence <= 1 ? confidence * 100 : confidence;
  return `${Math.round(percent)}%`;
}

function ScoreBadge({ value, label, missing }: { value: string; label: string; missing: boolean }) {
  return (
    <Badge variant={missing ? 'outline' : 'secondary'} title={`${label}: ${value}`}>
      {value}
    </Badge>
  );
}

function OpportunityName({ opportunity }: { opportunity: Opportunity }) {
  return (
    <div className="flex max-w-xs flex-col gap-0.5 whitespace-normal">
      <span className="font-medium text-foreground">{opportunity.name}</span>
      {opportunity.description === undefined || opportunity.description === '' ? null : (
        <span className="line-clamp-2 text-xs text-muted-foreground">
          {opportunity.description}
        </span>
      )}
    </div>
  );
}

function PlatformList({ platforms }: { platforms: readonly string[] }) {
  if (platforms.length === 0) {
    return <span className="text-muted-foreground">—</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {platforms.map((platform) => (
        <Badge key={platform} variant="outline">
          {platform}
        </Badge>
      ))}
    </span>
  );
}

function OpportunityRow({
  opportunity,
  score,
  selected,
  onSelect,
}: {
  opportunity: Opportunity;
  score: OpportunityScore | undefined;
  selected: boolean;
  onSelect: ((opportunity: Opportunity) => void) | undefined;
}) {
  const t = useT();
  const missingLabel = t('discovery.score.missing');
  const status = score?.status;
  const confidence =
    status === 'insufficient_data'
      ? undefined
      : (score?.evidenceConfidence ?? opportunity.confidence);

  const select = (): void => {
    onSelect?.(opportunity);
  };

  return (
    <TableRow
      data-selected={selected ? 'true' : undefined}
      tabIndex={onSelect === undefined ? undefined : 0}
      aria-label={
        onSelect === undefined
          ? undefined
          : t('discovery.table.row.open', { name: opportunity.name })
      }
      className={onSelect === undefined ? undefined : 'cursor-pointer'}
      onClick={onSelect === undefined ? undefined : select}
      onKeyDown={
        onSelect === undefined
          ? undefined
          : (event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                select();
              }
            }
      }
    >
      <TableCell>
        <OpportunityName opportunity={opportunity} />
      </TableCell>
      <TableCell>
        <PlatformList platforms={opportunity.platforms} />
      </TableCell>
      {DIMENSION_COLUMNS.map((column) => (
        <TableCell key={column.key}>
          <ScoreBadge
            label={t(column.labelKey)}
            value={formatScoreValue(score?.dimensions[column.key], status, missingLabel)}
            missing={status === 'insufficient_data' || score?.dimensions[column.key] === undefined}
          />
        </TableCell>
      ))}
      <TableCell>
        <ScoreBadge
          label={t('discovery.table.header.confidence')}
          value={formatConfidenceValue(confidence, missingLabel)}
          missing={
            status === 'insufficient_data' ||
            confidence === undefined ||
            !Number.isFinite(confidence) ||
            confidence < 0
          }
        />
      </TableCell>
    </TableRow>
  );
}

/**
 * Opportunity exploration table (§15.4).
 *
 * Columns are exactly the six dimensions plus confidence. Scores come from the
 * persisted `OpportunityScore` supplied by the caller; when a dimension was not
 * measured the cell says 数据不足 — it never renders an invented zero. The
 * component is presentational so list and detail queries stay in the route.
 */
export function OpportunityTable({
  opportunities,
  scoreByOpportunityId,
  selectedId,
  onSelect,
  emptyTitle,
  emptyDescription,
  emptyAction,
}: OpportunityTableProps) {
  const t = useT();
  return (
    <Table aria-label={t('discovery.table.aria')}>
      <TableHeader>
        <TableRow>
          <TableHead scope="col">{t('discovery.table.header.opportunity')}</TableHead>
          <TableHead scope="col">{t('discovery.table.header.platform')}</TableHead>
          {DIMENSION_COLUMNS.map((column) => (
            <TableHead key={column.key} scope="col">
              {t(column.labelKey)}
            </TableHead>
          ))}
          <TableHead scope="col">{t('discovery.table.header.confidence')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {opportunities.length === 0 ? (
          <TableRow>
            <TableCell colSpan={7} className="p-0">
              <EmptyState
                title={emptyTitle ?? t('discovery.table.empty.title')}
                {...(emptyDescription === undefined ? {} : { description: emptyDescription })}
                {...(emptyAction === undefined ? {} : { action: emptyAction })}
                className="border-0"
              />
            </TableCell>
          </TableRow>
        ) : (
          opportunities.map((opportunity) => (
            <OpportunityRow
              key={opportunity.id}
              opportunity={opportunity}
              score={scoreByOpportunityId?.[opportunity.id]}
              selected={selectedId === opportunity.id}
              onSelect={onSelect}
            />
          ))
        )}
      </TableBody>
    </Table>
  );
}
