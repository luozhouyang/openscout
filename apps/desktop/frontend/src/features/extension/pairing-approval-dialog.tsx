import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Button } from '@openscout/ui/components/button';
import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import type { Events } from '@wailsio/runtime';
import { useEffect, useRef, useState } from 'react';

import { subscribeWailsEvent } from '../../hooks/use-wails-event';
import { useT } from '../../i18n';
import { ExtensionService } from '../../lib/bindings';

type PairingRequest = Events.CustomEvents['extension.pairingRequest'];
type ExtensionStatus = Awaited<ReturnType<typeof ExtensionService.GetStatus>>;

const PAIRING_REFRESH_DEBOUNCE_MS = 150;

export function PairingApprovalDialog() {
  const t = useT();
  const [request, setRequest] = useState<PairingRequest | undefined>();
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const generationRef = useRef(0);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let active = true;

    const applyStatus = (status: ExtensionStatus): void => {
      if (!active) {
        return;
      }
      if (
        status.auth === 'pending' &&
        status.pendingRequest !== undefined &&
        status.pendingRequest !== null
      ) {
        const next = status.pendingRequest;
        setRequest((current) => (current?.requestId === next.requestId ? current : next));
        return;
      }
      if (status.auth === 'paired' || status.auth === 'unpaired') {
        setRequest(undefined);
      }
    };

    const refresh = (): void => {
      const generation = ++generationRef.current;
      void ExtensionService.GetStatus()
        .then((status) => {
          if (!active || generation !== generationRef.current) {
            return;
          }
          applyStatus(status);
        })
        .catch(() => {
          // A failed status read leaves the dialog as-is; the user can still
          // respond and the next event retries.
        });
    };

    const scheduleRefresh = (): void => {
      if (debounceRef.current !== undefined) {
        clearTimeout(debounceRef.current);
      }
      debounceRef.current = setTimeout(() => {
        debounceRef.current = undefined;
        if (active) {
          refresh();
        }
      }, PAIRING_REFRESH_DEBOUNCE_MS);
    };

    const unsubscribePairing = subscribeWailsEvent('extension.pairingRequest', scheduleRefresh);
    const unsubscribeStatus = subscribeWailsEvent('extension.statusChanged', scheduleRefresh);

    refresh();
    return () => {
      active = false;
      generationRef.current += 1;
      if (debounceRef.current !== undefined) {
        clearTimeout(debounceRef.current);
        debounceRef.current = undefined;
      }
      unsubscribePairing();
      unsubscribeStatus();
    };
  }, []);

  const respond = async (approve: boolean): Promise<void> => {
    if (request === undefined || pendingRef.current) {
      return;
    }
    pendingRef.current = true;
    setPending(true);
    try {
      await ExtensionService.RespondPairing({
        requestId: request.requestId,
        approve,
      });
      generationRef.current += 1;
      if (debounceRef.current !== undefined) {
        clearTimeout(debounceRef.current);
        debounceRef.current = undefined;
      }
      setRequest(undefined);
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  return (
    <Dialog open={request !== undefined} onOpenChange={() => undefined}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('extension.pairing.title')}</DialogTitle>
          <DialogDescription>{t('extension.pairing.description')}</DialogDescription>
        </DialogHeader>
        {request === undefined ? null : (
          <div className="space-y-2 text-sm">
            <p>
              {t('extension.pairing.extensionId')}{' '}
              <code className="break-all rounded bg-muted px-1 py-0.5 font-mono text-xs">
                {request.extensionId}
              </code>
            </p>
            <p className="text-muted-foreground">
              {t('extension.pairing.version', { version: request.extensionVersion })}
            </p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => void respond(false)}>
            {t('extension.pairing.deny')}
          </Button>
          <Button disabled={pending} onClick={() => void respond(true)}>
            {t('extension.pairing.allow')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
