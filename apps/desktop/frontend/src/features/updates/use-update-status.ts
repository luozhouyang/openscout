import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type { UpdateStatus as GeneratedUpdateStatus } from '../../../bindings/github.com/luozhouyang/openscout/apps/desktop/internal/system/models';
import type { UpdateStatus } from '@openscout/contracts';
import { useCallback, useEffect, useState } from 'react';

import { subscribeWailsEvent } from '../../hooks/use-wails-event';
import { SystemService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

function messageOf(error: unknown): string {
  if (isBindingError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

function mapUpdateStatus(raw: GeneratedUpdateStatus): UpdateStatus {
  const currentVersion = raw.currentVersion ?? raw.version ?? '';
  const status: UpdateStatus = {
    state: raw.state as UpdateStatus['state'],
    currentVersion,
    installable: Boolean(raw.installable),
    channel: 'stable',
  };
  if (raw.disabledReason !== undefined && raw.disabledReason !== '') {
    status.disabledReason = raw.disabledReason as UpdateStatus['disabledReason'];
  }
  if (raw.availableVersion !== undefined && raw.availableVersion !== '') {
    status.availableVersion = raw.availableVersion;
  }
  if (raw.releaseUrl !== undefined && raw.releaseUrl !== '') {
    status.releaseUrl = raw.releaseUrl;
  }
  if (raw.releaseNotes !== undefined) {
    status.releaseNotes = raw.releaseNotes;
  }
  if (raw.checkedAt !== undefined && raw.checkedAt !== '') {
    status.checkedAt = raw.checkedAt;
  }
  return status;
}

type ActionResult = UpdateStatus | { ok: boolean };

export interface UseUpdateStatusResult {
  status: UpdateStatus | undefined;
  error: string | undefined;
  pending: boolean;
  check: () => Promise<void>;
  install: () => Promise<void>;
  openReleasePage: () => Promise<void>;
}

export function useUpdateStatus(): UseUpdateStatusResult {
  const [status, setStatus] = useState<UpdateStatus | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let active = true;
    const unsubscribe = subscribeWailsEvent('update.statusChanged', (next) => {
      if (active) {
        setStatus(mapUpdateStatus(next));
      }
    });

    void SystemService.GetUpdateStatus()
      .then((next) => {
        if (active) {
          setStatus(mapUpdateStatus(next));
        }
      })
      .catch((caught: unknown) => {
        if (active) {
          setError(messageOf(caught));
        }
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const run = useCallback(async (action: () => Promise<ActionResult>) => {
    setPending(true);
    setError(undefined);
    try {
      const result = await action();
      if ('state' in result) {
        setStatus(result);
      }
    } catch (caught) {
      setError(messageOf(caught));
    } finally {
      setPending(false);
    }
  }, []);

  return {
    status,
    error,
    pending,
    check: () => run(async () => mapUpdateStatus(await SystemService.CheckUpdate())),
    install: () => run(async () => ({ ok: Boolean((await SystemService.InstallUpdate()).ok) })),
    openReleasePage: () =>
      run(async () => ({ ok: Boolean((await SystemService.OpenReleasePage()).ok) })),
  };
}
