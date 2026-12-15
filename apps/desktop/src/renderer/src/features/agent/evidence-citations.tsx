import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';

import { useT } from '../../i18n/hooks';
import { EvidenceButton } from '../evidence/evidence-button';
import type { AgentDataParts } from './types';

/** Evidence data part payload emitted by the research runtime. */
export type AgentEvidence = AgentDataParts['evidence'];

/**
 * Renders the evidence ids a research answer cites. The ids are opaque runtime
 * handles; the summary is the human-readable context when the runtime provides
 * one. An empty evidence part is reported honestly instead of rendering an
 * empty card.
 */
export function EvidenceCitations({ evidence }: { evidence: AgentEvidence }) {
  const t = useT();
  // Persisted/streamed JSON can be malformed; treat a missing list as empty.
  const ids = Array.isArray(evidence?.ids) ? evidence.ids : [];

  if (ids.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('agent.evidence.empty')}</p>;
  }

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('agent.evidence.title')}</CardTitle>
        {evidence.summary === undefined ? null : (
          <CardDescription>{evidence.summary}</CardDescription>
        )}
      </CardHeader>
      <CardContent>
        <EvidenceButton
          size="sm"
          items={ids.map((id) => ({ evidenceId: id }))}
          ariaLabel={t('agent.evidence.idsAria')}
        />
      </CardContent>
    </Card>
  );
}
