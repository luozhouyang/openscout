import type { ResearchCriticFinding } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';

import { useT } from '../../../i18n';

function severityKey(severity: ResearchCriticFinding['severity']): string {
  switch (severity) {
    case 'info':
      return 'research.cards.critic.severity.info';
    case 'warning':
      return 'research.cards.critic.severity.warning';
    case 'error':
      return 'research.cards.critic.severity.error';
  }
}

function severityVariant(
  severity: ResearchCriticFinding['severity'],
): 'secondary' | 'outline' | 'destructive' {
  switch (severity) {
    case 'info':
      return 'outline';
    case 'warning':
      return 'secondary';
    case 'error':
      return 'destructive';
  }
}

export interface CriticCardProps {
  findings: readonly ResearchCriticFinding[];
  /** Sends the findings back to the agent as the next request. */
  onAskAgent?: ((text: string) => void) | undefined;
}

/**
 * The critic's findings inline. Error findings block publish, so they carry a
 * destructive badge and a single action that hands the list back to the agent.
 */
export function CriticCard({ findings, onAskAgent }: CriticCardProps) {
  const t = useT();

  const ask = (): void => {
    if (onAskAgent === undefined) {
      return;
    }
    const summary = findings.map((finding) => `${finding.code}: ${finding.message}`).join('\n');
    onAskAgent(t('research.cards.critic.prompt', { findings: summary }));
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('research.cards.critic.title')}</CardTitle>
        <CardDescription>
          {t('research.cards.critic.count', { count: findings.length })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {findings.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('research.cards.critic.empty')}</p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {findings.map((finding) => (
              <li
                key={`${finding.code}:${finding.artifactId ?? ''}`}
                className="flex flex-wrap items-start gap-2 rounded-md border border-border p-2"
              >
                <Badge variant={severityVariant(finding.severity)}>
                  {t(severityKey(finding.severity))}
                </Badge>
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-xs text-muted-foreground">
                    {finding.code}
                  </span>
                  <span className="block text-sm">{finding.message}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={onAskAgent === undefined}
          onClick={ask}
        >
          {t('research.cards.critic.ask')}
        </Button>
      </CardContent>
    </Card>
  );
}
