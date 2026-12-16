import type { UpdateStatus } from '@openscout/contracts';
import { useCallback, useEffect, useState } from 'react';

import { invokeIpc, isIpcClientError } from '../../lib/ipc';

function messageOf(error: unknown): string {
  if (isIpcClientError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  return error instanceof Error ? error.message : String(error);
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
    const unsubscribe = window.openscout.on('update.statusChanged', (next) => {
      if (active) {
        setStatus(next);
      }
    });

    void invokeIpc('update.getStatus', undefined)
      .then((next) => {
        if (active) {
          setStatus(next);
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
    check: () => run(() => invokeIpc('update.check', undefined)),
    install: () => run(() => invokeIpc('update.install', undefined)),
    openReleasePage: () => run(() => invokeIpc('update.openReleasePage', undefined)),
  };
}
