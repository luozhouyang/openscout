import { Button } from '@openscout/ui/components/button';
import { Progress } from '@openscout/ui/components/progress';
import { Download } from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';

import { useT } from '../../i18n';
import { useUpdateStatus } from './use-update-status';

type WailsStyle = CSSProperties & {
  '--wails-draggable'?: 'drag' | 'no-drag';
};

const NO_DRAG_STYLE: WailsStyle = { '--wails-draggable': 'no-drag' };

export function UpdateTitlebarButton() {
  const t = useT();
  const { status, install, pending } = useUpdateStatus();
  const [open, setOpen] = useState(false);
  const [dismissedVersion, setDismissedVersion] = useState<string | undefined>();
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handlePointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Node && rootRef.current?.contains(event.target) === true) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  if (status === undefined) {
    return null;
  }
  if (status.availableVersion !== undefined && dismissedVersion === status.availableVersion) {
    return null;
  }

  const downloading = status.state === 'downloading';
  const downloaded = status.state === 'downloaded';
  if (!downloading && !downloaded) {
    return null;
  }

  const version = status.availableVersion ?? '';
  const percent = Math.round(status.progress?.percent ?? 0);
  const label = downloading
    ? t('common.update.downloading', { version })
    : t('common.update.ready', { version });
  const dismiss = (): void => {
    setDismissedVersion(status.availableVersion);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative flex items-center" style={NO_DRAG_STYLE}>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="relative"
        style={NO_DRAG_STYLE}
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label}
        onClick={() => setOpen((value) => !value)}
      >
        <Download className="size-4" aria-hidden="true" />
        {downloading ? (
          <span className="absolute -bottom-0.5 right-0.5 rounded bg-background px-0.5 text-[9px] font-medium leading-none tabular-nums text-muted-foreground">
            {percent}%
          </span>
        ) : (
          <span
            className="absolute right-1 top-1 size-1.5 rounded-full bg-primary"
            aria-hidden="true"
          />
        )}
      </Button>
      {open ? (
        <div
          role="dialog"
          aria-label={label}
          className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-lg border border-border bg-popover p-3 text-popover-foreground shadow-lg"
          style={NO_DRAG_STYLE}
        >
          {downloading ? (
            <div className="space-y-3">
              <p className="text-sm">{t('common.update.downloading', { version })}</p>
              <div className="flex items-center gap-2">
                <Progress
                  value={percent}
                  className="h-2 flex-1"
                  aria-label={t('common.update.progressLabel')}
                />
                <span className="tabular-nums text-xs text-muted-foreground">{percent}%</span>
              </div>
              <div className="flex justify-end">
                <Button size="sm" variant="ghost" onClick={dismiss} disabled={pending}>
                  {t('common.update.dismiss')}
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm">{t('common.update.ready', { version })}</p>
              <div className="flex justify-end gap-2">
                <Button size="sm" variant="ghost" onClick={dismiss} disabled={pending}>
                  {t('common.update.later')}
                </Button>
                <Button size="sm" onClick={() => void install()} disabled={pending}>
                  {t('common.update.restartNow')}
                </Button>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
