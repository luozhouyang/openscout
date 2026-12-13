import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@product-scout/ui/components/dialog';
import { Button } from '@product-scout/ui/components/button';
import type { IpcEventPayload } from '@product-scout/contracts';
import { useEffect, useState } from 'react';

import { invokeIpc } from '../../lib/ipc';

type PairingRequest = IpcEventPayload<'extension.pairingRequest'>;

export function PairingApprovalDialog() {
  const [request, setRequest] = useState<PairingRequest | undefined>();
  const [pending, setPending] = useState(false);

  useEffect(() => {
    const unsubscribePairing = window.productIntelligence.on('extension.pairingRequest', (next) => {
      setRequest(next);
    });

    // The event can be emitted while this renderer is not mounted (for example
    // after the window was closed to the tray and then recreated). Pull the
    // pending request on mount and on every status change so the Allow dialog
    // is recoverable instead of silently timing out after 60 seconds.
    const sync = (): void => {
      void invokeIpc('extension.getStatus', undefined)
        .then((status) => {
          if (status.pendingRequest !== undefined) {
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
    const unsubscribeStatus = window.productIntelligence.on('extension.statusChanged', sync);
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
      await invokeIpc('extension.respondPairing', {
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
            loaded the Product Intelligence extension.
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
