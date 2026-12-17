import { apiClient } from '../../lib/api-client';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@openscout/ui/components/dialog';
import { Skeleton } from '@openscout/ui/components/skeleton';
import { Textarea } from '@openscout/ui/components/textarea';
import type { McpServerSummary } from '@openscout/contracts';
import { CircleAlert, CircleCheck, Plug } from 'lucide-react';
import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import { EmptyState } from '../../components/empty-state';
import { useApiQuery } from '../../hooks/use-api-query';
import { useT } from '../../i18n';
import { isIpcClientError } from '../../lib/ipc';
import { McpImportDialog, McpServerForm } from './mcp-server-form';

type TestNotice =
  | { serverId: string; status: 'running' }
  | { serverId: string; status: 'ok'; toolCount: number; latencyMs: number }
  | { serverId: string; status: 'error'; message: string };

function describeError(error: unknown, fallback: string): string {
  if (isIpcClientError(error)) {
    return error.message === '' ? error.code : error.message;
  }
  if (error instanceof Error && error.message !== '') {
    return error.message;
  }
  return fallback;
}

/** Header names that already have a value in the secret store; never the values. */
function storedSecretHeaders(server: McpServerSummary): string[] {
  return Object.entries(server.hasSecret)
    .filter(([, stored]) => stored)
    .map(([header]) => header);
}

function TestResult({ notice }: { notice: TestNotice | undefined }) {
  const t = useT();
  if (notice === undefined || notice.status === 'running') {
    return null;
  }
  if (notice.status === 'ok') {
    return (
      <Alert>
        <CircleCheck />
        <AlertTitle>{t('settings.mcp.test.title')}</AlertTitle>
        <AlertDescription>{`${notice.toolCount} tools · ${notice.latencyMs} ms`}</AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="destructive">
      <CircleAlert />
      <AlertTitle>{t('settings.mcp.test.title')}</AlertTitle>
      <AlertDescription>{notice.message}</AlertDescription>
    </Alert>
  );
}

function McpServerCard({
  server,
  notice,
  testing,
  toggling,
  confirmingDelete,
  deleting,
  onTest,
  onToggle,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}: {
  server: McpServerSummary;
  notice: TestNotice | undefined;
  testing: boolean;
  toggling: boolean;
  confirmingDelete: boolean;
  deleting: boolean;
  onTest: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onRequestDelete: () => void;
  onCancelDelete: () => void;
  onConfirmDelete: () => void;
}) {
  const t = useT();
  const secrets = storedSecretHeaders(server);

  return (
    <Card size="sm">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle>{server.name}</CardTitle>
          <Badge variant="outline">{server.transport}</Badge>
          <Badge variant={server.enabled ? 'default' : 'secondary'}>
            {server.enabled ? t('settings.mcp.card.enabled') : t('settings.mcp.card.disabled')}
          </Badge>
          <Badge variant="outline">
            {t('settings.mcp.card.tools', {
              exposed: server.exposedCount,
              total: server.toolCount,
            })}
          </Badge>
        </div>
        <CardDescription>
          <code className="break-all font-mono text-xs text-foreground">{server.url}</code>
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          {t('settings.mcp.card.approval')}{' '}
          <code className="font-mono text-xs text-foreground">{server.approvalMode}</code>
        </p>
        <div className="text-sm text-muted-foreground">
          <p>{t('settings.mcp.card.secrets')}</p>
          {secrets.length === 0 ? (
            <p className="text-xs">{t('settings.mcp.card.noSecrets')}</p>
          ) : (
            <ul className="mt-1 flex flex-wrap gap-1.5">
              {secrets.map((header) => (
                <li key={header}>
                  <code className="font-mono text-xs text-foreground">{header}</code>
                </li>
              ))}
            </ul>
          )}
        </div>
        {server.lastError === undefined ? null : (
          <p className="text-xs text-destructive">{server.lastError}</p>
        )}
        {confirmingDelete ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('settings.mcp.delete.title')}</AlertTitle>
            <AlertDescription>
              <p>{t('settings.mcp.delete.description', { name: server.name })}</p>
              <div className="mt-3 flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={deleting}
                  onClick={onCancelDelete}
                >
                  {t('settings.mcp.action.cancel')}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={deleting}
                  onClick={onConfirmDelete}
                >
                  {deleting ? t('settings.mcp.delete.deleting') : t('settings.mcp.delete.confirm')}
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}
        <TestResult notice={notice} />
      </CardContent>
      <CardFooter className="justify-end gap-2">
        <Button variant="outline" size="sm" disabled={testing || toggling} onClick={onTest}>
          {testing ? t('settings.mcp.action.testing') : t('settings.mcp.action.test')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          aria-label={t('settings.mcp.card.editLabel', { name: server.name })}
          onClick={onEdit}
        >
          {t('settings.mcp.action.edit')}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          disabled={deleting}
          aria-label={t('settings.mcp.card.deleteLabel', { name: server.name })}
          onClick={onRequestDelete}
        >
          {t('settings.mcp.action.delete')}
        </Button>
        <Button
          variant={server.enabled ? 'outline' : 'default'}
          size="sm"
          disabled={testing || toggling}
          aria-pressed={server.enabled}
          onClick={onToggle}
        >
          {server.enabled ? t('settings.mcp.action.disable') : t('settings.mcp.action.enable')}
        </Button>
      </CardFooter>
    </Card>
  );
}

function ExportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT();
  const [document, setDocument] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    setDocument(undefined);
    setError(undefined);
    void apiClient.mcp
      .exportServers(undefined)
      .then((exported) => {
        if (!cancelled) {
          setDocument(typeof exported === 'string' ? exported : JSON.stringify(exported, null, 2));
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(describeError(caught, t('settings.mcp.export.failed')));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [open, t]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{t('settings.mcp.export.title')}</DialogTitle>
          <DialogDescription>{t('settings.mcp.export.description')}</DialogDescription>
        </DialogHeader>
        {error === undefined ? null : (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('settings.mcp.export.title')}</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Textarea
          aria-label={t('settings.mcp.export.label')}
          value={document ?? ''}
          readOnly
          rows={12}
          spellCheck={false}
          className="font-mono text-xs"
        />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t('settings.mcp.export.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function McpServerSettings() {
  const t = useT();
  const { data, error, isLoading, refetch } = useApiQuery('mcp.listServers');
  const [notice, setNotice] = useState<TestNotice | undefined>(undefined);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [togglePendingIds, setTogglePendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deletingId, setDeletingId] = useState<string | undefined>(undefined);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [formMode, setFormMode] = useState<{ kind: 'create' } | { kind: 'edit'; id: string }>();
  const [importOpen, setImportOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (noticeTimer.current !== undefined) {
        clearTimeout(noticeTimer.current);
      }
    };
  }, []);

  const scheduleClear = (): void => {
    if (noticeTimer.current !== undefined) {
      clearTimeout(noticeTimer.current);
    }
    noticeTimer.current = setTimeout(() => {
      setNotice(undefined);
    }, 6000);
  };

  const markPending = (
    setter: Dispatch<SetStateAction<ReadonlySet<string>>>,
    id: string,
    pending: boolean,
  ): void => {
    setter((current) => {
      const next = new Set(current);
      if (pending) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const test = async (server: McpServerSummary): Promise<void> => {
    if (noticeTimer.current !== undefined) {
      clearTimeout(noticeTimer.current);
    }
    setActionError(undefined);
    setNotice({ serverId: server.id, status: 'running' });
    markPending(setPendingIds, server.id, true);
    try {
      const result = await apiClient.mcp.testServer({ id: server.id });
      if (result.ok) {
        setNotice({
          serverId: server.id,
          status: 'ok',
          toolCount: result.toolCount,
          latencyMs: result.latencyMs,
        });
      } else {
        setNotice({
          serverId: server.id,
          status: 'error',
          message: result.error ?? t('settings.mcp.error.title'),
        });
      }
    } catch (caught) {
      setNotice({
        serverId: server.id,
        status: 'error',
        message: describeError(caught, t('settings.mcp.error.title')),
      });
    } finally {
      markPending(setPendingIds, server.id, false);
      scheduleClear();
    }
  };

  const toggle = async (server: McpServerSummary): Promise<void> => {
    setActionError(undefined);
    markPending(setTogglePendingIds, server.id, true);
    try {
      await apiClient.mcp.saveServer({ id: server.id, enabled: !server.enabled });
      await refetch();
    } catch (caught) {
      setActionError(describeError(caught, t('settings.mcp.error.title')));
    } finally {
      markPending(setTogglePendingIds, server.id, false);
    }
  };

  const remove = async (server: McpServerSummary): Promise<void> => {
    setActionError(undefined);
    setDeletingId(server.id);
    try {
      await apiClient.mcp.deleteServer({ id: server.id });
      setConfirmDeleteId(undefined);
      await refetch();
    } catch (caught) {
      setActionError(describeError(caught, t('settings.mcp.delete.failed')));
    } finally {
      setDeletingId(undefined);
    }
  };

  const refetchQuietly = async (): Promise<void> => {
    try {
      await refetch();
    } catch {
      // The server is already persisted; the query reports list errors itself.
    }
  };

  const servers = data ?? [];
  const editingServer =
    formMode?.kind === 'edit' ? servers.find((server) => server.id === formMode.id) : undefined;

  return (
    <div className="flex flex-col gap-4">
      <Alert>
        <CircleAlert />
        <AlertTitle>{t('settings.mcp.trust.title')}</AlertTitle>
        <AlertDescription>{t('settings.mcp.trust.description')}</AlertDescription>
      </Alert>

      <div
        role="toolbar"
        aria-label={t('settings.mcp.toolbar.aria')}
        className="flex flex-wrap items-center gap-2"
      >
        <Button
          size="sm"
          onClick={() => {
            setActionError(undefined);
            setFormMode({ kind: 'create' });
          }}
        >
          {t('settings.mcp.action.add')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setActionError(undefined);
            setImportOpen(true);
          }}
        >
          {t('settings.mcp.action.import')}
        </Button>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setActionError(undefined);
            setExportOpen(true);
          }}
        >
          {t('settings.mcp.action.export')}
        </Button>
      </div>

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.mcp.error.title')}</AlertTitle>
          <AlertDescription>
            <p>{error.message}</p>
            <Button
              variant="outline"
              size="sm"
              className="mt-3"
              onClick={() => {
                void refetch();
              }}
            >
              {t('settings.platforms.error.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.mcp.error.title')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}

      {isLoading && data === undefined ? (
        <Skeleton
          role="status"
          aria-label={t('settings.mcp.loading')}
          className="h-40 w-full rounded-xl"
        />
      ) : data !== undefined && servers.length === 0 ? (
        <EmptyState
          icon={Plug}
          title={t('settings.mcp.empty')}
          description={t('settings.mcp.empty.description')}
          action={
            <Button
              size="sm"
              onClick={() => {
                setActionError(undefined);
                setFormMode({ kind: 'create' });
              }}
            >
              {t('settings.mcp.empty.action')}
            </Button>
          }
        />
      ) : (
        <div className="flex flex-col gap-3">
          {servers.map((server) => (
            <McpServerCard
              key={server.id}
              server={server}
              notice={notice?.serverId === server.id ? notice : undefined}
              testing={pendingIds.has(server.id)}
              toggling={togglePendingIds.has(server.id)}
              confirmingDelete={confirmDeleteId === server.id}
              deleting={deletingId === server.id}
              onTest={() => {
                void test(server);
              }}
              onToggle={() => {
                void toggle(server);
              }}
              onEdit={() => {
                setActionError(undefined);
                setFormMode({ kind: 'edit', id: server.id });
              }}
              onRequestDelete={() => {
                setActionError(undefined);
                setConfirmDeleteId(server.id);
              }}
              onCancelDelete={() => {
                setConfirmDeleteId(undefined);
              }}
              onConfirmDelete={() => {
                void remove(server);
              }}
            />
          ))}
        </div>
      )}

      {formMode === undefined ? null : (
        <McpServerForm
          key={formMode.kind === 'edit' ? formMode.id : 'new-mcp-server'}
          {...(editingServer === undefined ? {} : { server: editingServer })}
          open
          onOpenChange={(open) => {
            if (!open) {
              setFormMode(undefined);
            }
          }}
          onSaved={() => refetchQuietly()}
        />
      )}

      <McpImportDialog
        open={importOpen}
        onOpenChange={(open) => {
          setImportOpen(open);
        }}
        onImported={() => refetchQuietly()}
      />

      <ExportDialog
        open={exportOpen}
        onOpenChange={(open) => {
          setExportOpen(open);
        }}
      />
    </div>
  );
}
