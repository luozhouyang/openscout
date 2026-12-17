import type { ResearchCriticFinding } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { CircleAlertIcon } from 'lucide-react';

import { useT } from '../../../i18n';

export interface ContractRefusalCardProps {
  findings: readonly ResearchCriticFinding[];
  /** Keeps researching instead of publishing. */
  onContinue: () => void;
  /** Publishes the current evidence as an inconclusive conclusion. */
  onPublishInconclusive: () => void;
}

/**
 * Publish was refused because the evidence contract is not met. Both honest
 * exits are offered: keep collecting, or publish an inconclusive result.
 */
export function ContractRefusalCard({
  findings,
  onContinue,
  onPublishInconclusive,
}: ContractRefusalCardProps) {
  const t = useT();

  return (
    <Card size="sm" className="ring-destructive/30">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CircleAlertIcon aria-hidden="true" className="size-4 text-destructive" />
          {t('research.cards.refusal.title')}
        </CardTitle>
        <CardDescription>{t('research.cards.refusal.description')}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {findings.length === 0 ? null : (
          <ul className="flex flex-col gap-1.5">
            {findings.map((finding) => (
              <li key={finding.code} className="rounded-md border border-border p-2">
                <span className="block font-mono text-xs text-muted-foreground">
                  {finding.code}
                </span>
                <span className="block text-sm">{finding.message}</span>
              </li>
            ))}
          </ul>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" variant="outline" onClick={onContinue}>
            {t('research.cards.refusal.continue')}
          </Button>
          <Button type="button" size="sm" variant="secondary" onClick={onPublishInconclusive}>
            {t('research.cards.refusal.publish')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
