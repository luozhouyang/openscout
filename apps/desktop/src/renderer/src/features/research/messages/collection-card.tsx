import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Progress } from '@openscout/ui/components/progress';
import { useState } from 'react';

import { useT } from '../../../i18n';
import { invokeIpc } from '../../../lib/ipc';

export type CollectionStatus = 'running' | 'paused' | 'completed' | 'failed';

export interface CollectionCardProps {
  platform: string;
  /** Fraction complete, 0–1. */
  progress: number;
  pagesDone?: number | undefined;
  pagesTotal?: number | undefined;
  status?: CollectionStatus | undefined;
  /** Persisted research task id used by the pause/resume/cancel IPC calls. */
  taskId?: string | undefined;
  onPause?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
}

function statusKey(status: CollectionStatus): string {
  switch (status) {
    case 'running':
      return 'research.cards.collection.status.running';
    case 'paused':
      return 'research.cards.collection.status.paused';
    case 'completed':
      return 'research.cards.collection.status.completed';
    case 'failed':
      return 'research.cards.collection.status.failed';
  }
}

/**
 * Live collection progress for one platform. Pause/resume and cancel go to the
 * same `research.*` IPC channels the task monitor uses; a caller can override
 * them for a different transport.
 */
export function CollectionCard({
  platform,
  progress,
  pagesDone,
  pagesTotal,
  status = 'running',
  taskId,
  onPause,
  onCancel,
}: CollectionCardProps) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const control = async (channel: 'research.pause' | 'research.resume' | 'research.cancel') => {
    if (taskId === undefined) {
      return;
    }
    setBusy(true);
    setFailed(false);
    try {
      await invokeIpc(channel, { id: taskId });
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const paused = status === 'paused';
  const percent = Math.round(Math.min(1, Math.max(0, progress)) * 100);

  const pause =
    onPause ??
    (taskId === undefined
      ? undefined
      : () => {
          void control(paused ? 'research.resume' : 'research.pause');
        });
  const cancel =
    onCancel ??
    (taskId === undefined
      ? undefined
      : () => {
          void control('research.cancel');
        });

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('research.cards.collection.title', { platform })}</CardTitle>
        <CardAction>
          <Badge variant={status === 'failed' ? 'destructive' : 'outline'}>
            {t(statusKey(status))}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <Progress
          value={percent}
          max={100}
          aria-label={t('research.cards.collection.progressAria')}
        />
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>{t('research.cards.collection.progress', { percent })}</span>
          {pagesDone === undefined ? null : (
            <>
              <span aria-hidden="true">·</span>
              <span>
                {pagesTotal === undefined
                  ? t('research.cards.collection.pagesGeneric', { done: pagesDone })
                  : t('research.cards.collection.pages', {
                      done: pagesDone,
                      total: pagesTotal,
                    })}
              </span>
            </>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pause === undefined || busy || status === 'completed' || status === 'failed'}
            onClick={pause}
          >
            {paused ? t('research.cards.collection.resume') : t('research.cards.collection.pause')}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={cancel === undefined || busy || status === 'completed'}
            onClick={cancel}
          >
            {t('research.cards.collection.cancel')}
          </Button>
        </div>
        {failed ? (
          <p role="alert" className="text-xs text-destructive">
            {t('research.cards.collection.failed')}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
