import type { AgentSessionStatus, ResearchRunStatus } from '@openscout/contracts';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import { Square } from 'lucide-react';
import { useEffect, useState } from 'react';

import { formatDuration } from '../../components/task-diagnostics';
import { useT } from '../../i18n';

/** Picks the run-header status copy from the persisted session + research state. */
export function runStatusKey(
  sessionStatus: AgentSessionStatus | undefined,
  researchStatus: ResearchRunStatus | undefined,
): string {
  if (sessionStatus === undefined) {
    return 'research.header.status.idle';
  }
  switch (sessionStatus) {
    case 'active':
      return researchStatus === 'open' || researchStatus === undefined
        ? 'research.header.status.collecting'
        : 'research.header.status.analyzing';
    case 'completed':
      if (researchStatus === 'finalized') {
        return 'research.header.status.published';
      }
      if (researchStatus === 'abandoned') {
        return 'research.header.status.incomplete';
      }
      return 'research.status.completed';
    case 'cancelled':
      return 'research.header.status.stopped';
    case 'failed':
      return 'research.status.failed';
  }
}

export interface RunHeaderProps {
  objective?: string | undefined;
  sessionStatus?: AgentSessionStatus | undefined;
  researchStatus?: ResearchRunStatus | undefined;
  startedAt?: string | undefined;
  onStop?: (() => void) | undefined;
  stopping?: boolean;
  stopError?: boolean;
}

/**
 * Sticky conversation header: the objective, run status, live elapsed time and
 * a Stop action while the run is active. It collapses to status-only content
 * when the session has not started.
 */
export function RunHeader({
  objective,
  sessionStatus,
  researchStatus,
  startedAt,
  onStop,
  stopping = false,
  stopError = false,
}: RunHeaderProps) {
  const t = useT();
  const active = sessionStatus === 'active';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) {
      return;
    }
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1_000);
    return () => {
      window.clearInterval(timer);
    };
  }, [active]);

  const started = startedAt === undefined ? Number.NaN : Date.parse(startedAt);
  const elapsedMs = active && Number.isFinite(started) ? Math.max(0, now - started) : undefined;
  const statusKey = runStatusKey(sessionStatus, researchStatus);

  return (
    <header className="sticky top-0 z-10 flex shrink-0 items-center gap-3 border-b border-border bg-background/95 px-4 py-2 backdrop-blur">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <span
          className="min-w-0 truncate text-sm font-medium text-foreground"
          title={objective}
          aria-label={t('research.header.objective.aria')}
        >
          {objective ?? '—'}
        </span>
        <Badge
          variant={
            sessionStatus === 'failed'
              ? 'destructive'
              : sessionStatus === 'completed'
                ? 'secondary'
                : 'outline'
          }
        >
          {t(statusKey)}
        </Badge>
        {elapsedMs === undefined ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">
            {t('research.header.elapsed', { duration: formatDuration(elapsedMs) })}
          </span>
        )}
      </div>

      {onStop === undefined ? null : (
        <Button type="button" size="sm" variant="outline" disabled={stopping} onClick={onStop}>
          <Square aria-hidden="true" />
          {stopping ? t('research.header.stopping') : t('research.header.stop')}
        </Button>
      )}
      {stopError ? (
        <span role="alert" className="text-xs text-destructive">
          {t('research.header.stopFailed')}
        </span>
      ) : null}
    </header>
  );
}
