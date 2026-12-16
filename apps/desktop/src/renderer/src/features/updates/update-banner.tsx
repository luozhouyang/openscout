import { Button } from '@openscout/ui/components/button';
import { Progress } from '@openscout/ui/components/progress';
import { Download, X } from 'lucide-react';
import { useState } from 'react';

import { useT } from '../../i18n';
import { useUpdateStatus } from './use-update-status';

export function UpdateBanner() {
  const t = useT();
  const { status, install, pending } = useUpdateStatus();
  const [dismissedVersion, setDismissedVersion] = useState<string | undefined>();

  if (status === undefined) {
    return null;
  }

  if (status.availableVersion !== undefined && dismissedVersion === status.availableVersion) {
    return null;
  }

  const dismiss = (): void => {
    setDismissedVersion(status.availableVersion);
  };

  if (status.state === 'downloading') {
    const percent = Math.round(status.progress?.percent ?? 0);
    return (
      <div className="border-b border-border bg-muted/40 px-4 py-2" role="status">
        <div className="mx-auto flex max-w-5xl items-center gap-3 text-sm">
          <Download className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">
            {t('common.update.downloading', { version: status.availableVersion ?? '' })}
          </span>
          <Progress
            value={percent}
            className="max-w-64 flex-1"
            aria-label={t('common.update.progressLabel')}
          />
          <span className="tabular-nums text-muted-foreground">{percent}%</span>
          <Button
            size="sm"
            variant="ghost"
            onClick={dismiss}
            aria-label={t('common.update.dismiss')}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    );
  }

  if (status.state !== 'downloaded') {
    return null;
  }

  return (
    <div className="border-b border-border bg-primary/5 px-4 py-2" role="status">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 text-sm">
        <span className="min-w-0 flex-1 truncate">
          {t('common.update.ready', { version: status.availableVersion ?? '' })}
        </span>
        <Button size="sm" onClick={() => void install()} disabled={pending}>
          {t('common.update.restartNow')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setDismissedVersion(status.availableVersion)}
          disabled={pending}
        >
          {t('common.update.later')}
        </Button>
      </div>
    </div>
  );
}
