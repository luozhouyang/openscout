import type {} from '../../../bindings/github.com/wailsapp/wails/v3/internal/eventdata.js';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Skeleton } from '@openscout/ui/components/skeleton';
import { CircleAlert } from 'lucide-react';
import { useState } from 'react';

import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useWailsEvent } from '../../hooks/use-wails-event';
import { ExtensionService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

interface ActionError {
  code?: string;
  message: string;
}

function toActionError(error: unknown): ActionError {
  if (isBindingError(error)) {
    return { code: error.code, message: error.message === '' ? error.code : error.message };
  }
  return { message: error instanceof Error ? error.message : 'The operation failed.' };
}

export function ExtensionSettingsPage() {
  const { data, error, isLoading, refetch } = useBindingQuery(['extension', 'getStatus'], () =>
    ExtensionService.GetStatus(),
  );
  const [pending, setPending] = useState(false);
  const [actionError, setActionError] = useState<ActionError | undefined>();

  useWailsEvent('extension.statusChanged', () => {
    void refetch();
  });

  const revoke = async (): Promise<void> => {
    setPending(true);
    setActionError(undefined);
    try {
      await ExtensionService.RevokePairing();
      await refetch();
    } catch (caught) {
      setActionError(toActionError(caught));
    } finally {
      setPending(false);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title="Browser Extension"
        description="Pair the collector extension with this desktop app over a loopback WebSocket."
        actions={
          data === undefined ? null : (
            <Badge variant={data.connected ? 'default' : 'secondary'}>
              {data.connected
                ? 'Connected'
                : data.auth === 'pending'
                  ? 'Approval pending'
                  : 'Not connected'}
            </Badge>
          )
        }
      />

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>Extension status unavailable</AlertTitle>
          <AlertDescription>{error.message}</AlertDescription>
        </Alert>
      ) : null}

      {isLoading && data === undefined ? (
        <Skeleton className="h-40 w-full rounded-xl" />
      ) : (
        <Card size="sm">
          <CardHeader>
            <CardTitle>Browser connection</CardTitle>
            <CardDescription>
              The extension connects to this app over a loopback WebSocket. Traffic never leaves
              this machine.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={data?.connected ? 'default' : 'secondary'}>
                {data?.connected
                  ? 'Connected'
                  : data?.auth === 'pending'
                    ? 'Waiting for approval'
                    : 'Not connected'}
              </Badge>
              {data?.port === undefined ? null : <Badge variant="outline">Port {data.port}</Badge>}
              {data?.extensionVersion === undefined ? null : (
                <Badge variant="outline">Extension {data.extensionVersion}</Badge>
              )}
            </div>

            {data?.extensionId === undefined ? (
              <p className="text-sm text-muted-foreground">
                Open the OpenScout extension in your browser. The first connection asks for approval
                in this window.
              </p>
            ) : (
              <>
                <p className="text-sm text-muted-foreground">Paired extension</p>
                <code className="break-all rounded bg-muted px-2 py-1 font-mono text-xs">
                  {data.extensionId}
                </code>
                {data.lastSeenAt === undefined ? null : (
                  <p className="text-xs text-muted-foreground">Last seen {data.lastSeenAt}</p>
                )}
                <Button
                  size="sm"
                  variant="destructive"
                  disabled={pending}
                  onClick={() => void revoke()}
                >
                  {pending ? 'Revoking…' : 'Revoke authorization'}
                </Button>
              </>
            )}

            {actionError === undefined ? null : (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{actionError.code ?? 'Operation failed'}</AlertTitle>
                <AlertDescription>{actionError.message}</AlertDescription>
              </Alert>
            )}
          </CardContent>
        </Card>
      )}
    </PageShell>
  );
}
