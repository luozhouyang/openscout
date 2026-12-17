import { Badge } from '@openscout/ui/components/badge';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import type { Opportunity, OpportunityScore } from '@openscout/contracts';
import type { ReactNode } from 'react';

import { useT } from '../../i18n';

const DEFAULT_MISSING_LABEL = '数据不足';

function formatScore(
  score: OpportunityScore | undefined,
  missingLabel: string = DEFAULT_MISSING_LABEL,
): string {
  if (
    score === undefined ||
    score.status === 'insufficient_data' ||
    score.totalScore === undefined
  ) {
    return missingLabel;
  }
  return `${Math.round(score.totalScore)}`;
}

function formatPercent(
  value: number | undefined,
  missingLabel: string = DEFAULT_MISSING_LABEL,
): string {
  if (value === undefined || !Number.isFinite(value) || value < 0) {
    return missingLabel;
  }
  const percent = value <= 1 ? value * 100 : value;
  return `${Math.round(percent)}%`;
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">{children}</dd>
    </div>
  );
}

function LabelList({ values, empty }: { values: readonly string[]; empty: string }) {
  if (values.length === 0) {
    return <span className="text-muted-foreground">{empty}</span>;
  }
  return (
    <span className="flex flex-wrap gap-1">
      {values.map((value) => (
        <Badge key={value} variant="outline">
          {value}
        </Badge>
      ))}
    </span>
  );
}

export interface OpportunityCardProps {
  opportunity: Opportunity;
  /** Optional persisted score; omitted means the card makes no score claim. */
  score?: OpportunityScore | undefined;
}

/**
 * Compact opportunity summary used by the Overview tab. It renders only the
 * persisted opportunity record (and score when supplied) and is deliberately
 * free of invented targets or metrics.
 */
export function OpportunityCard({ opportunity, score }: OpportunityCardProps) {
  const t = useT();
  const missingLabel = t('discovery.score.missing');
  const totalScore = formatScore(score, missingLabel);
  const confidence = score?.status === 'insufficient_data' ? undefined : score?.evidenceConfidence;
  const confidenceLabel = formatPercent(confidence, missingLabel);

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{opportunity.name}</CardTitle>
        {opportunity.description === undefined || opportunity.description === '' ? null : (
          <CardDescription>{opportunity.description}</CardDescription>
        )}
        <CardAction>
          <Badge variant="outline">{opportunity.status}</Badge>
        </CardAction>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label={t('discovery.card.platforms')}>
            <LabelList values={opportunity.platforms} empty={t('discovery.card.noPlatforms')} />
          </Field>
          <Field label={t('discovery.card.targetMarkets')}>
            <LabelList
              values={opportunity.targetMarkets}
              empty={t('discovery.card.noTargetMarkets')}
            />
          </Field>
          <Field label={t('discovery.card.totalScore')}>
            <Badge variant={totalScore === missingLabel ? 'outline' : 'secondary'}>
              {totalScore}
            </Badge>
          </Field>
          <Field label={t('discovery.card.confidence')}>
            <Badge
              variant={
                score?.evidenceConfidence === undefined || score.status === 'insufficient_data'
                  ? 'outline'
                  : 'secondary'
              }
            >
              {confidenceLabel}
            </Badge>
          </Field>
        </dl>
      </CardContent>
    </Card>
  );
}
