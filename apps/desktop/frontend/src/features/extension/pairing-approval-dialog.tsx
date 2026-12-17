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
import { useEffect, useState } from 'react';

import { subscribeWailsEvent } from '../../hooks/use-wails-event';
import { ExtensionService } from '../../lib/bindings';

type PairingRequest = Events.CustomEvents['extension.pairingRequest'];

export function PairingApprovalDialog() {
  const [request, setRequest] = useState<PairingRequest | undefined>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const unsubscribePairing = subscribeWailsEvent('extension.pairingRequest', (next) => {
      setRequest(next);
    });

    // The event can be emitted while this renderer is not mounted (for example
    // after the window was closed to the tray and then recreated). Pull the
    // pending request on mount and on every status change so the Allow dialog
    // is recoverable instead of silently timing out after 60 seconds.
    const sync = (): void => {
      void ExtensionService.GetStatus()
        .then((status) => {
          if (status.pendingRequest !== undefined && status.pendingRequest !== null) {
            setRequest(status.pendingRequest);
            return;
          }
          if (status.auth === 'unpaired' || status.auth === 'paired') {
            setRequest(undefined);
          }
        })
        .catch(() => {
          // A failed status read leaves the dialog as-is; the user can still
          // respond and the next event retries.
        });
    };

    sync();
    const unsubscribeStatus = subscribeWailsEvent('extension.statusChanged', sync);
    return () => {
      unsubscribePairing();
      unsubscribeStatus();
    };
  }, []);

  const respond = async (approve: boolean): Promise<void> => {
    if (request === undefined) {
      return;
    }
    setPending(true);
    try {
      await ExtensionService.RespondPairing({
        requestId: request.requestId,
        approve,
      });
      setRequest(undefined);
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog open={request !== undefined} onOpenChange={() => undefined}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Allow browser extension?</DialogTitle>
          <DialogDescription>
            A browser extension wants to exchange product data with this app. Approve only if you
            loaded the OpenScout extension.
          </DialogDescription>
        </DialogHeader>
        {request === undefined ? null : (
          <div className="space-y-2 text-sm">
            <p>
              Extension ID:{' '}
              <code className="break-all rounded bg-muted px-1 py-0.5 font-mono text-xs">
                {request.extensionId}
              </code>
            </p>
            <p className="text-muted-foreground">Version {request.extensionVersion}</p>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => void respond(false)}>
            Deny
          </Button>
          <Button disabled={pending} onClick={() => void respond(true)}>
            Allow
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
