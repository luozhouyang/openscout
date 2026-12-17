import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type { ExtensionStatus } from '@openscout/contracts';
import { CircleAlert, Settings2 } from 'lucide-react';

import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { ExtensionService } from '../../lib/bindings';
import { useT } from '../../i18n';
import { formatCollectionDate } from './format';
import { extensionState } from './extension-status';

const TITLE_KEYS = {
  pending: 'collection.extension.banner.pending',
  pairedOffline: 'collection.extension.banner.hint',
  notPaired: 'collection.extension.banner.notPaired',
} as const;

/**
 * Page-level extension health. The connection is global, so this renders only
 * while something needs the user's attention — a healthy channel takes no space.
 */
export function ExtensionBanner() {
  const t = useT();
  const query = useBindingQuery(['extension', 'getStatus'], () => ExtensionService.GetStatus());
  const { refetch } = query;

  useWailsEvent('extension.statusChanged', () => {
    void refetch();
  });

  const state = extensionState(query.data as unknown as ExtensionStatus | undefined);
  if (state === 'loading' || state === 'connected') {
    return null;
  }

  const status = query.data;
  const lastSeen = formatCollectionDate(status?.lastSeenAt);
  const tone =
    state === 'notPaired' ? 'border-border bg-muted/40' : 'border-amber-500/40 bg-amber-500/10';
  const details = [
    status?.extensionVersion === undefined
      ? undefined
      : t('collection.extension.version', { version: status.extensionVersion }),
    lastSeen === undefined ? undefined : t('collection.extension.lastSeen', { date: lastSeen }),
  ]
    .filter((part) => part !== undefined)
    .join(' · ');

  return (
    <div
      role="status"
      className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-sm ${tone}`}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <p className="flex items-center gap-2">
          <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
          <span>{t(TITLE_KEYS[state])}</span>
        </p>
        {details === '' ? null : <p className="pl-6 text-xs text-muted-foreground">{details}</p>}
      </div>
      <a
        href="#/settings/extension"
        className="flex shrink-0 items-center gap-1 text-sm underline underline-offset-4"
      >
        <Settings2 className="size-4" aria-hidden="true" />
        {t('collection.extension.manage')}
      </a>
    </div>
  );
}
