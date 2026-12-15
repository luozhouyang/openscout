import type { ResearchArtifact, ResearchArtifactKind } from '@product-scout/contracts';
import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';

import { useT } from '../../../i18n';
import { EvidenceButton } from '../../evidence/evidence-button';

const KIND_KEYS: Record<ResearchArtifactKind, string> = {
  market: 'research.cards.artifact.kind.market',
  competition: 'research.cards.artifact.kind.competition',
  customer: 'research.cards.artifact.kind.customer',
  profit: 'research.cards.artifact.kind.profit',
  trend: 'research.cards.artifact.kind.trend',
  discovery: 'research.cards.artifact.kind.discovery',
  entry: 'research.cards.artifact.kind.entry',
};

function statusKey(status: ResearchArtifact['status']): string {
  switch (status) {
    case 'fresh':
      return 'research.cards.artifact.status.fresh';
    case 'stale':
      return 'research.cards.artifact.status.stale';
    case 'rejected':
      return 'research.cards.artifact.status.rejected';
  }
}

function statusVariant(
  status: ResearchArtifact['status'],
): 'secondary' | 'destructive' | 'outline' {
  switch (status) {
    case 'fresh':
      return 'secondary';
    case 'stale':
      return 'destructive';
    case 'rejected':
      return 'outline';
  }
}

/** Compact one-line rendering of an artifact's scope object. */
export function artifactScopeText(scope: Record<string, unknown>): string {
  const entries = Object.entries(scope)
    .slice(0, 4)
    .map(([key, value]) => {
      const rendered = typeof value === 'string' ? value : JSON.stringify(value);
      return `${key}=${rendered ?? ''}`;
    });
  return entries.length === 0 ? '—' : entries.join(' · ');
}

export interface ArtifactCardProps {
  artifact: ResearchArtifact;
  onViewDetails?: ((artifact: ResearchArtifact) => void) | undefined;
  onRecompute?: ((artifact: ResearchArtifact) => void) | undefined;
}

/**
 * One analysis artifact with its scope, evidence count and freshness. The
 * stale/rejected badge is intentionally loud: the critic blocks publish on a
 * stale artifact, so the state must be visible where the artifact is shown.
 */
export function ArtifactCard({ artifact, onViewDetails, onRecompute }: ArtifactCardProps) {
  const t = useT();

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t(KIND_KEYS[artifact.kind])}</CardTitle>
        <CardAction>
          <Badge variant={statusVariant(artifact.status)}>{t(statusKey(artifact.status))}</Badge>
        </CardAction>
        <p className="min-w-0 truncate font-mono text-xs text-muted-foreground">
          {artifactScopeText(artifact.scope)}
        </p>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{t('research.cards.artifact.evidence', { count: artifact.evidenceIds.length })}</span>
        {artifact.evidenceIds.length === 0 ? null : (
          <EvidenceButton
            size="sm"
            items={artifact.evidenceIds.map((evidenceId) => ({ evidenceId }))}
          />
        )}
        <span aria-hidden="true">·</span>
        <span className="font-mono">{artifact.computedAt}</span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={onViewDetails === undefined}
          onClick={() => {
            onViewDetails?.(artifact);
          }}
        >
          {t('research.cards.artifact.view')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={onRecompute === undefined}
          onClick={() => {
            onRecompute?.(artifact);
          }}
        >
          {t('research.cards.artifact.recompute')}
        </Button>
      </CardContent>
    </Card>
  );
}
