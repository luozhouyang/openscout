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
import { Input } from '@openscout/ui/components/input';
import { Label } from '@openscout/ui/components/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import { CircleAlert, Store } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT } from '../../../i18n';
import { OpsStoresService } from '../../../lib/bindings';

const CONNECTION_LIST_INPUT = { limit: 100 };

const CAPABILITY_KEYS = [
  'productsRead',
  'productsWrite',
  'ordersRead',
  'fulfillmentWrite',
  'adsRead',
] as const;

type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

const PLATFORM_OPTIONS = [{ value: 'etsy', label: 'Etsy' }] as const;
const DEFAULT_PLATFORM = 'etsy';

interface ConnectionCapabilities {
  productsRead?: boolean;
  productsWrite?: boolean;
  ordersRead?: boolean;
  fulfillmentWrite?: boolean;
  adsRead?: boolean;
}

interface ConnectionRecord {
  id: string;
  platform?: string;
  shopExternalId?: string;
  shopName?: string;
  status?: string;
  scopes?: string[];
  capabilities?: ConnectionCapabilities;
  hasToken?: boolean;
  lastSyncedAt?: string | null;
  lastError?: string | null;
}

interface ConnectionFormState {
  id?: string;
  platform: string;
  shopExternalId: string;
  shopName: string;
  accessToken: string;
  scopes: string;
}

type Feedback = { kind: 'success' | 'error'; title: string; message: string };

function errorMessage(cause: unknown, fallback: string): string {
  const raw =
    cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  return redactFailureReason(raw) ?? fallback;
}

function parseScopes(raw: string): string[] {
  return raw
    .split(',')
    .map((scope) => scope.trim())
    .filter((scope) => scope !== '');
}

function emptyForm(): ConnectionFormState {
  return {
    platform: DEFAULT_PLATFORM,
    shopExternalId: '',
    shopName: '',
    accessToken: '',
    scopes: '',
  };
}

function editForm(connection: ConnectionRecord): ConnectionFormState {
  return {
    id: connection.id,
    platform: (connection.platform ?? '').trim() || DEFAULT_PLATFORM,
    shopExternalId: connection.shopExternalId ?? '',
    shopName: connection.shopName ?? '',
    accessToken: '',
    scopes: (connection.scopes ?? []).join(', '),
  };
}

function connectionName(connection: ConnectionRecord, fallback: string): string {
  const shopName = connection.shopName?.trim();
  if (shopName !== undefined && shopName !== '') {
    return shopName;
  }
  const externalId = connection.shopExternalId?.trim();
  if (externalId !== undefined && externalId !== '') {
    return externalId;
  }
  return connection.id === '' ? fallback : connection.id;
}

function capabilityEnabled(connection: ConnectionRecord, key: CapabilityKey): boolean {
  return connection.capabilities?.[key] === true;
}

/**
 * Stores page for the ops workspace. It lists real Wails-backed connections,
 * lets the operator create/edit/delete connections and trigger syncs, and
 * surfaces capability and authorization state without inventing data.
 */
export function StoresPage() {
  const t = useT();
  const connectionsQuery = useBindingQuery(
    ['ops', 'stores', 'connections', CONNECTION_LIST_INPUT],
    () => OpsStoresService.ListConnections(CONNECTION_LIST_INPUT),
  );

  const [form, setForm] = useState<ConnectionFormState | undefined>(undefined);
  const [formError, setFormError] = useState<string | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [feedback, setFeedback] = useState<Feedback | undefined>(undefined);

  const connections = (connectionsQuery.data?.connections ?? []) as ConnectionRecord[];
  const isBusy = busy !== undefined;
  const queryError =
    connectionsQuery.error === null || connectionsQuery.error === undefined
      ? undefined
      : errorMessage(connectionsQuery.error, t('opsStores.errorFallback'));

  const refetch = connectionsQuery.refetch;

  const openCreate = (): void => {
    setForm(emptyForm());
    setFormError(undefined);
    setNotice(undefined);
    setActionError(undefined);
    setFeedback(undefined);
  };

  const openEdit = (connection: ConnectionRecord): void => {
    setForm(editForm(connection));
    setFormError(undefined);
    setNotice(undefined);
    setActionError(undefined);
    setFeedback(undefined);
  };

  const closeForm = (): void => {
    if (saving) {
      return;
    }
    setForm(undefined);
    setFormError(undefined);
  };

  const updateField = <K extends keyof ConnectionFormState>(
    key: K,
    value: ConnectionFormState[K],
  ): void => {
    setForm((current) => (current === undefined ? current : { ...current, [key]: value }));
  };

  const handleSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (form === undefined) {
      return;
    }
    setFormError(undefined);
    const platform = form.platform.trim().toLowerCase();
    if (platform === '') {
      setFormError(t('opsStores.form.requiredPlatform'));
      return;
    }
    const shopExternalId = form.shopExternalId.trim();
    if (shopExternalId === '') {
      setFormError(t('opsStores.form.requiredShopExternalId'));
      return;
    }
    const accessToken = form.accessToken.trim();
    const input = {
      ...(form.id === undefined || form.id === '' ? {} : { id: form.id }),
      platform,
      shopExternalId,
      shopName: form.shopName.trim(),
      scopes: parseScopes(form.scopes),
      ...(accessToken === '' ? {} : { accessToken }),
    };
    setSaving(true);
    try {
      const saved = await OpsStoresService.SaveConnection(input);
      const savedName =
        typeof saved?.shopName === 'string' && saved.shopName.trim() !== ''
          ? saved.shopName
          : typeof saved?.shopExternalId === 'string' && saved.shopExternalId.trim() !== ''
            ? saved.shopExternalId
            : shopExternalId;
      setForm(undefined);
      setFormError(undefined);
      setNotice(t('opsStores.saveSuccess', { name: savedName }));
      await refetch();
    } catch (cause) {
      setFormError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (connection: ConnectionRecord): Promise<void> => {
    setActionError(undefined);
    setNotice(undefined);
    setFeedback(undefined);
    setBusy(`delete:${connection.id}`);
    try {
      const deleted = await OpsStoresService.DeleteConnection({ id: connection.id });
      if (!deleted) {
        setActionError(t('opsStores.deleteFailed'));
        return;
      }
      setNotice(
        t('opsStores.deleteSuccess', {
          name: connectionName(connection, t('opsStores.table.emptyValue')),
        }),
      );
      await refetch();
    } catch (cause) {
      setActionError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setBusy(undefined);
    }
  };

  const handleSync = async (connection: ConnectionRecord): Promise<void> => {
    setActionError(undefined);
    setNotice(undefined);
    setFeedback(undefined);
    setBusy(`sync:${connection.id}`);
    try {
      const result = await OpsStoresService.SyncConnection({ id: connection.id });
      setFeedback({
        kind: 'success',
        title: t('opsStores.sync.successTitle'),
        message: t('opsStores.sync.success', {
          products: result?.productsSynced ?? 0,
          orders: result?.ordersSynced ?? 0,
        }),
      });
      await refetch();
    } catch (cause) {
      setFeedback({
        kind: 'error',
        title: t('opsStores.sync.error'),
        message: errorMessage(cause, t('opsStores.sync.errorFallback')),
      });
      void refetch();
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <PageShell>
      <PageHeader
        title={t('opsStores.title')}
        description={t('opsStores.description')}
        actions={
          <>
            <Button
              variant="outline"
              size="sm"
              disabled={connectionsQuery.isFetching}
              onClick={() => void refetch()}
            >
              {t('opsStores.refresh')}
            </Button>
            <Button size="sm" onClick={openCreate}>
              {t('opsStores.add')}
            </Button>
          </>
        }
      />

      {notice !== undefined ? (
        <Alert>
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      ) : null}

      {actionError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('opsStores.actionError')}</AlertTitle>
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      ) : null}

      {feedback !== undefined ? (
        <Alert variant={feedback.kind === 'error' ? 'destructive' : 'default'}>
          {feedback.kind === 'error' ? <CircleAlert /> : null}
          <AlertTitle>{feedback.title}</AlertTitle>
          <AlertDescription>{feedback.message}</AlertDescription>
        </Alert>
      ) : null}

      {form !== undefined ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>
              {form.id === undefined
                ? t('opsStores.form.createTitle')
                : t('opsStores.form.editTitle')}
            </CardTitle>
            <CardDescription>
              {form.id === undefined
                ? t('opsStores.form.createDescription')
                : t('opsStores.form.editDescription')}
            </CardDescription>
          </CardHeader>
          <form onSubmit={(event) => void handleSave(event)}>
            <CardContent className="flex flex-col gap-4">
              {formError !== undefined ? (
                <Alert variant="destructive">
                  <AlertTitle>{t('opsStores.formError')}</AlertTitle>
                  <AlertDescription>{formError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="grid gap-4 sm:grid-cols-2">
                <SelectField
                  id="connection-platform"
                  label={t('opsStores.form.platform')}
                  value={form.platform}
                  options={[...PLATFORM_OPTIONS]}
                  onValueChange={(value) => updateField('platform', value)}
                  hint={t('opsStores.form.platformHint')}
                />
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="connection-shop-external-id">
                    {t('opsStores.form.shopExternalId')}
                  </Label>
                  <Input
                    id="connection-shop-external-id"
                    value={form.shopExternalId}
                    placeholder={t('opsStores.form.shopExternalIdPlaceholder')}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => updateField('shopExternalId', event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="connection-shop-name">{t('opsStores.form.shopName')}</Label>
                  <Input
                    id="connection-shop-name"
                    value={form.shopName}
                    placeholder={t('opsStores.form.shopNamePlaceholder')}
                    autoComplete="off"
                    onChange={(event) => updateField('shopName', event.target.value)}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="connection-access-token">{t('opsStores.form.accessToken')}</Label>
                  <Input
                    id="connection-access-token"
                    type="password"
                    value={form.accessToken}
                    autoComplete="off"
                    aria-describedby="connection-access-token-hint"
                    onChange={(event) => updateField('accessToken', event.target.value)}
                  />
                  <p id="connection-access-token-hint" className="text-xs text-muted-foreground">
                    {t('opsStores.form.accessTokenHint')}
                  </p>
                </div>
                <div className="flex flex-col gap-1.5 sm:col-span-2">
                  <Label htmlFor="connection-scopes">{t('opsStores.form.scopes')}</Label>
                  <Input
                    id="connection-scopes"
                    value={form.scopes}
                    autoComplete="off"
                    spellCheck={false}
                    aria-describedby="connection-scopes-hint"
                    onChange={(event) => updateField('scopes', event.target.value)}
                  />
                  <p id="connection-scopes-hint" className="text-xs text-muted-foreground">
                    {t('opsStores.form.scopesHint')}
                  </p>
                </div>
              </div>
            </CardContent>
            <CardFooter className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" disabled={saving}>
                {saving ? t('opsStores.form.saving') : t('opsStores.form.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving}
                onClick={closeForm}
              >
                {t('opsStores.form.cancel')}
              </Button>
            </CardFooter>
          </form>
        </Card>
      ) : null}

      {queryError !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('opsStores.error')}</AlertTitle>
          <AlertDescription>
            <p>{queryError}</p>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => void refetch()}>
              {t('opsStores.retry')}
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}

      {connectionsQuery.isLoading ? <LoadingState label={t('opsStores.loading')} /> : null}

      {!connectionsQuery.isLoading && connections.length === 0 && queryError === undefined ? (
        <EmptyState
          icon={Store}
          title={t('opsStores.empty')}
          description={t('opsStores.emptyDescription')}
        />
      ) : null}

      {!connectionsQuery.isLoading && connections.length > 0 ? (
        <div className="rounded-lg border border-border">
          <Table aria-label={t('opsStores.table.aria')}>
            <TableHeader>
              <TableRow>
                <TableHead>{t('opsStores.table.platform')}</TableHead>
                <TableHead>{t('opsStores.table.shop')}</TableHead>
                <TableHead>{t('opsStores.table.externalId')}</TableHead>
                <TableHead>{t('opsStores.table.status')}</TableHead>
                <TableHead>{t('opsStores.table.capabilities')}</TableHead>
                <TableHead>{t('opsStores.table.token')}</TableHead>
                <TableHead>{t('opsStores.table.lastSyncedAt')}</TableHead>
                <TableHead>{t('opsStores.table.lastError')}</TableHead>
                <TableHead>{t('opsStores.table.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {connections.map((connection) => {
                const name = connectionName(connection, t('opsStores.table.emptyValue'));
                const emptyValue = t('opsStores.table.emptyValue');
                const hasToken = connection.hasToken === true;
                const status = (connection.status ?? '').trim();
                const isUnauthorized = status.toLowerCase().includes('unauthorized');
                const lastError =
                  typeof connection.lastError === 'string'
                    ? redactFailureReason(connection.lastError)
                    : undefined;
                const hasAnyCapability = CAPABILITY_KEYS.some((key) =>
                  capabilityEnabled(connection, key),
                );
                const productsWrite = capabilityEnabled(connection, 'productsWrite');
                return (
                  <TableRow key={connection.id}>
                    <TableCell>{(connection.platform ?? '').trim() || emptyValue}</TableCell>
                    <TableCell>{(connection.shopName ?? '').trim() || emptyValue}</TableCell>
                    <TableCell>{(connection.shopExternalId ?? '').trim() || emptyValue}</TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        {status === '' ? (
                          <span>{emptyValue}</span>
                        ) : (
                          <Badge variant={isUnauthorized ? 'destructive' : 'secondary'}>
                            {status}
                          </Badge>
                        )}
                        {isUnauthorized ? (
                          <span className="text-xs text-destructive">
                            {t('opsStores.status.unauthorizedHint')}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex max-w-xs flex-wrap items-center gap-1">
                        {CAPABILITY_KEYS.map((key) => {
                          const enabled = capabilityEnabled(connection, key);
                          const label = `${key}: ${
                            enabled
                              ? t('opsStores.capability.supported')
                              : t('opsStores.capability.unsupported')
                          }`;
                          return (
                            <Badge
                              key={key}
                              variant={enabled ? 'secondary' : 'outline'}
                              className={enabled ? undefined : 'opacity-60'}
                              title={label}
                              aria-label={label}
                            >
                              {key}
                            </Badge>
                          );
                        })}
                      </div>
                      {!hasAnyCapability ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t('opsStores.capability.none')}
                        </p>
                      ) : null}
                      {!productsWrite ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {t('opsStores.capability.productsWriteUnavailable')}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col items-start gap-1">
                        <Badge variant={hasToken ? 'secondary' : 'destructive'}>
                          {hasToken ? t('opsStores.token.present') : t('opsStores.token.missing')}
                        </Badge>
                        {!hasToken ? (
                          <span className="text-xs text-destructive">
                            {t('opsStores.token.missingHint')}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>{(connection.lastSyncedAt ?? '').trim() || emptyValue}</TableCell>
                    <TableCell>
                      {lastError !== undefined && lastError !== '' ? (
                        <span className="block max-w-xs text-xs whitespace-normal text-destructive">
                          {lastError}
                        </span>
                      ) : (
                        emptyValue
                      )}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label={t('opsStores.action.editNamed', { name })}
                          disabled={isBusy}
                          onClick={() => openEdit(connection)}
                        >
                          {t('opsStores.action.edit')}
                        </Button>
                        <Button
                          variant="outline"
                          size="xs"
                          aria-label={t('opsStores.action.syncNamed', { name })}
                          disabled={isBusy}
                          onClick={() => void handleSync(connection)}
                        >
                          {t('opsStores.action.sync')}
                        </Button>
                        <Button
                          variant="destructive"
                          size="xs"
                          aria-label={t('opsStores.action.deleteNamed', { name })}
                          disabled={isBusy}
                          onClick={() => void handleDelete(connection)}
                        >
                          {t('opsStores.action.delete')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </PageShell>
  );
}
