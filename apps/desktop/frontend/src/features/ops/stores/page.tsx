import type { AuthField } from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration/models';
import type {
  OpsConnectStep,
  OpsConnection,
  OpsPlatformDescriptor,
  OpsStartConnectInput,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { Browser } from '@wailsio/runtime';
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
import { CircleAlert, CircleCheck, Store } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';

import { EmptyState } from '../../../components/empty-state';
import { LoadingState } from '../../../components/loading-state';
import { PageHeader } from '../../../components/page-header';
import { PageShell } from '../../../components/page-shell';
import { SelectField } from '../../../components/select-field';
import { redactFailureReason } from '../../../components/task-diagnostics';
import { useBindingQuery } from '../../../hooks/use-binding-query';
import { useT, type TranslateFunction } from '../../../i18n';
import { OpsStoresService } from '../../../lib/bindings';
import { isBindingError } from '../../../lib/errors';
import { platformLabel, platformOptions } from '../shared/connections';
import { OPS_DEFAULT_PAGE_SIZE, OpsPagination } from '../shared/pagination';

const CAPABILITY_KEYS = [
  'productsRead',
  'productsWrite',
  'productsCreate',
  'ordersRead',
  'ordersDetail',
  'fulfillmentWrite',
  'adsRead',
] as const;

type CapabilityKey = (typeof CAPABILITY_KEYS)[number];

const KNOWN_STATUSES = new Set(['connected', 'error', 'needs_reauth']);

const NATIVE_SELECT_CLASS =
  'h-9 w-full rounded-lg border border-input bg-transparent px-3 py-1 text-sm shadow-xs transition-colors outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50';

interface Feedback {
  kind: 'success' | 'error';
  title: string;
  message: string;
}

function errorMessage(cause: unknown, fallback: string): string {
  if (isBindingError(cause)) {
    return (
      redactFailureReason(cause.message.trim() === '' ? cause.code : cause.message) ?? fallback
    );
  }
  const raw =
    cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : undefined;
  return redactFailureReason(raw) ?? fallback;
}

function openAuthorizeInBrowser(url: string): void {
  const fallback = (): void => {
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };
  try {
    const result = Browser.OpenURL(url) as unknown;
    if (result !== null && typeof result === 'object' && 'catch' in result) {
      void Promise.resolve(result).catch(() => {
        fallback();
      });
    }
  } catch {
    fallback();
  }
}

function connectionAuthMethod(
  connection: OpsConnection,
  catalog: readonly OpsPlatformDescriptor[],
) {
  const descriptor = catalog.find((platform) => platform.platform === connection.platform);
  const methods = descriptor?.authMethods ?? [];
  return (
    methods.find((method) => method.id === connection.authMethod) ??
    (methods.length === 1 ? methods[0] : undefined)
  );
}

function isCredentialsConnection(
  connection: OpsConnection,
  catalog: readonly OpsPlatformDescriptor[],
): boolean {
  const method = connectionAuthMethod(connection, catalog);
  if (method !== undefined) {
    return (method.kind ?? '').trim().toLowerCase() === 'credentials';
  }
  const authMethod = (connection.authMethod ?? '').trim().toLowerCase();
  return authMethod !== '' && !authMethod.includes('oauth');
}

function connectionName(
  connection: Pick<OpsConnection, 'id' | 'shopName' | 'shopExternalId'> | null | undefined,
  fallback: string,
): string {
  const shopName = connection?.shopName?.trim();
  if (shopName !== undefined && shopName !== '') {
    return shopName;
  }
  const externalId = connection?.shopExternalId?.trim();
  if (externalId !== undefined && externalId !== '') {
    return externalId;
  }
  const id = connection?.id?.trim() ?? '';
  return id === '' ? fallback : id;
}

function connectionStatusKey(status: string | null | undefined): string {
  return (status ?? '').trim().toLowerCase();
}

function connectionStatusLabel(status: string | null | undefined, t: TranslateFunction): string {
  const normalized = connectionStatusKey(status);
  if (KNOWN_STATUSES.has(normalized)) {
    return t(`opsStores.status.${normalized}`);
  }
  return (status ?? '').trim();
}

function statusBadgeVariant(
  status: string | null | undefined,
): 'secondary' | 'destructive' | 'outline' {
  const normalized = connectionStatusKey(status);
  if (normalized === 'connected') {
    return 'secondary';
  }
  if (normalized === 'error') {
    return 'destructive';
  }
  return 'outline';
}

function methodKindLabel(kind: string | null | undefined, t: TranslateFunction): string {
  const normalized = (kind ?? '').trim().toLowerCase();
  if (normalized === 'oauth') {
    return t('opsStores.authMethod.oauth');
  }
  if (normalized === 'credentials') {
    return t('opsStores.authMethod.credentials');
  }
  return normalized === '' ? t('opsStores.authMethod.custom') : (kind ?? '').trim();
}

function isStepCompleted(step: OpsConnectStep): boolean {
  return (
    step.status?.trim().toLowerCase() === 'completed' ||
    step.stepType?.trim().toLowerCase() === 'completed'
  );
}

function isStepFailed(step: OpsConnectStep): boolean {
  const status = (step.status ?? '').trim().toLowerCase();
  const stepType = (step.stepType ?? '').trim().toLowerCase();
  return (
    status === 'failed' ||
    status === 'error' ||
    status === 'cancelled' ||
    status === 'canceled' ||
    status === 'expired' ||
    status === 'timeout' ||
    stepType === 'failed'
  );
}

function isAwaitingOAuth(step: OpsConnectStep | undefined): boolean {
  if (step === undefined) {
    return false;
  }
  const status = (step.status ?? '').trim().toLowerCase();
  const stepType = (step.stepType ?? '').trim().toLowerCase();
  return status === 'awaiting_oauth' || stepType === 'oauth_authorize';
}

function validateFields(
  fields: AuthField[],
  values: Record<string, string>,
  t: TranslateFunction,
): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    if (field.required && (values[field.key] ?? '').trim() === '') {
      errors[field.key] = t('opsStores.wizard.fieldRequired', { field: field.label });
    }
  }
  return errors;
}

function collectFieldValues(
  fields: AuthField[],
  values: Record<string, string>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const field of fields) {
    const raw = (values[field.key] ?? '').trim();
    if (raw !== '') {
      result[field.key] = raw;
    }
  }
  return result;
}

function initialMethodId(descriptor: OpsPlatformDescriptor | undefined): string {
  const methods = descriptor?.authMethods ?? [];
  if (methods.length === 1) {
    return methods[0]?.id ?? '';
  }
  return '';
}

interface DynamicFieldsProps {
  fields: AuthField[];
  values: Record<string, string>;
  errors: Record<string, string>;
  onChange: (key: string, value: string) => void;
  disabled: boolean;
  idPrefix: string;
}

function DynamicFields({
  fields,
  values,
  errors,
  onChange,
  disabled,
  idPrefix,
}: DynamicFieldsProps) {
  const t = useT();
  if (fields.length === 0) {
    return null;
  }
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {fields.map((field) => {
        const id = `${idPrefix}-${field.key}`;
        const error = errors[field.key];
        const isSelect = field.type === 'select' || (field.options?.length ?? 0) > 0;
        const value = values[field.key] ?? '';
        return (
          <div key={field.key} className="flex flex-col gap-1.5">
            <Label htmlFor={id}>{field.label}</Label>
            {isSelect ? (
              <select
                id={id}
                className={NATIVE_SELECT_CLASS}
                value={value}
                disabled={disabled}
                aria-required={field.required ? true : undefined}
                aria-invalid={error === undefined ? undefined : true}
                onChange={(event) => onChange(field.key, event.target.value)}
              >
                <option value="">{t('opsStores.wizard.selectPlaceholder')}</option>
                {(field.options ?? []).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            ) : (
              <Input
                id={id}
                type={
                  field.secret || field.type === 'password'
                    ? 'password'
                    : field.type === 'url'
                      ? 'url'
                      : 'text'
                }
                value={value}
                placeholder={field.placeholder ?? ''}
                disabled={disabled}
                autoComplete="off"
                spellCheck={false}
                aria-required={field.required ? true : undefined}
                aria-invalid={error === undefined ? undefined : true}
                onChange={(event) => onChange(field.key, event.target.value)}
              />
            )}
            {error === undefined ? null : (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            )}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Stores page for the API-first ops workspace. Platform descriptors from
 * `GetPlatformCatalog` drive a dynamic connect wizard; stored connections are
 * managed through Wails bindings without any local mirrored platform data.
 */
export function StoresPage() {
  const t = useT();
  const catalogQuery = useBindingQuery(['ops', 'stores', 'catalog'], () =>
    OpsStoresService.GetPlatformCatalog(),
  );

  const [platformFilter, setPlatformFilter] = useState('');
  const [pageIndex, setPageIndex] = useState(0);
  const [pageSize, setPageSize] = useState(OPS_DEFAULT_PAGE_SIZE);
  const connectionsQuery = useBindingQuery(
    ['ops', 'stores', 'connections', platformFilter, pageIndex, pageSize],
    () =>
      OpsStoresService.ListConnections({
        ...(platformFilter === '' ? {} : { platform: platformFilter }),
        limit: pageSize,
        offset: pageIndex * pageSize,
      }),
    { staleTime: 0 },
  );

  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [actionError, setActionError] = useState<string | undefined>(undefined);
  const [feedback, setFeedback] = useState<Feedback | undefined>(undefined);
  const [busy, setBusy] = useState<string | undefined>(undefined);

  const [pendingDeleteId, setPendingDeleteId] = useState<string | undefined>(undefined);
  const [editConnection, setEditConnection] = useState<OpsConnection | undefined>(undefined);
  const [editName, setEditName] = useState('');
  const [editError, setEditError] = useState<string | undefined>(undefined);
  const [editSaving, setEditSaving] = useState(false);

  const [credentialsConnection, setCredentialsConnection] = useState<OpsConnection | undefined>(
    undefined,
  );
  const [credentialsValues, setCredentialsValues] = useState<Record<string, string>>({});
  const [credentialsFieldErrors, setCredentialsFieldErrors] = useState<Record<string, string>>({});
  const [credentialsError, setCredentialsError] = useState<string | undefined>(undefined);
  const [credentialsSaving, setCredentialsSaving] = useState(false);

  const [wizardOpen, setWizardOpen] = useState(false);
  const [reauthId, setReauthId] = useState<string | undefined>(undefined);
  const [wizardPlatform, setWizardPlatform] = useState('');
  const [wizardMethodId, setWizardMethodId] = useState('');
  const [wizardValues, setWizardValues] = useState<Record<string, string>>({});
  const [wizardFieldErrors, setWizardFieldErrors] = useState<Record<string, string>>({});
  const [wizardError, setWizardError] = useState<string | undefined>(undefined);
  const [wizardBusy, setWizardBusy] = useState(false);
  const [wizardStep, setWizardStep] = useState<OpsConnectStep | undefined>(undefined);

  const catalog: OpsPlatformDescriptor[] = catalogQuery.data ?? [];
  const connections: OpsConnection[] = connectionsQuery.data?.connections ?? [];
  const total = connectionsQuery.data?.total ?? 0;
  const availablePlatforms = catalog.filter((platform) => platform.available);
  const platformFilterOptions = [
    { value: '', label: t('opsStores.filter.allPlatforms') },
    ...platformOptions(catalog, []).map((option) => ({
      value: option.value,
      label: platformLabel(option.value, catalog) || option.label,
    })),
  ];

  const refetch = connectionsQuery.refetch;
  const refetchCatalog = catalogQuery.refetch;

  const catalogError =
    catalogQuery.error === null || catalogQuery.error === undefined
      ? undefined
      : errorMessage(catalogQuery.error, t('opsStores.errorFallback'));
  const queryError =
    connectionsQuery.error === null || connectionsQuery.error === undefined
      ? undefined
      : errorMessage(connectionsQuery.error, t('opsStores.errorFallback'));

  const selectedDescriptor = catalog.find((platform) => platform.platform === wizardPlatform);
  const authMethods = selectedDescriptor?.authMethods ?? [];
  const selectedMethod =
    authMethods.find((method) => method.id === wizardMethodId) ??
    (authMethods.length === 1 ? authMethods[0] : undefined);

  const pollFlowId = isAwaitingOAuth(wizardStep) ? (wizardStep?.flowId ?? '') : '';
  const credentialsMethod =
    credentialsConnection === undefined
      ? undefined
      : connectionAuthMethod(credentialsConnection, catalog);
  const credentialsFields = credentialsMethod?.fields ?? [];

  const resetWizardState = (): void => {
    setWizardOpen(false);
    setWizardStep(undefined);
    setWizardError(undefined);
    setWizardFieldErrors({});
    setWizardValues({});
    setReauthId(undefined);
    setWizardMethodId('');
    setWizardPlatform('');
  };

  useEffect(() => {
    if (
      connections.length === 0 &&
      pageIndex > 0 &&
      connectionsQuery.isSuccess &&
      !connectionsQuery.isFetching &&
      connectionsQuery.data !== undefined &&
      queryError === undefined
    ) {
      setPageIndex((current) => Math.max(0, current - 1));
    }
  }, [
    connections.length,
    pageIndex,
    connectionsQuery.data,
    connectionsQuery.isFetching,
    connectionsQuery.isSuccess,
    queryError,
  ]);

  useEffect(() => {
    if (pollFlowId === '') {
      return;
    }
    let stopped = false;
    let inFlight = false;
    const poll = async (): Promise<void> => {
      if (stopped || inFlight) {
        return;
      }
      inFlight = true;
      try {
        const next = await OpsStoresService.GetConnectSession({ flowId: pollFlowId });
        if (!stopped && next !== undefined && next !== null) {
          setWizardStep(next);
        }
      } catch (cause) {
        if (!stopped) {
          const message = errorMessage(cause, t('opsStores.errorFallback'));
          setWizardStep((current) =>
            current === undefined
              ? current
              : {
                  ...current,
                  status: 'failed',
                  stepType: 'failed',
                  errorCode: 'poll_failed',
                  errorMessage: message,
                },
          );
        }
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [pollFlowId, t]);

  useEffect(() => {
    if (!wizardOpen || wizardStep === undefined || !isStepCompleted(wizardStep)) {
      return;
    }
    const name = connectionName(
      wizardStep.connection,
      selectedDescriptor?.displayName ?? wizardStep.platform ?? t('opsStores.table.emptyValue'),
    );
    setWizardBusy(false);
    resetWizardState();
    setNotice(t('opsStores.wizard.success', { name }));
    void refetch();
  }, [wizardOpen, wizardStep, selectedDescriptor?.displayName, refetch, t]);

  const clearFeedback = (): void => {
    setNotice(undefined);
    setActionError(undefined);
    setFeedback(undefined);
  };

  const openWizard = (platformKey?: string): void => {
    clearFeedback();
    const initialPlatform =
      platformKey ??
      availablePlatforms.find((platform) => platform.available)?.platform ??
      catalog[0]?.platform ??
      '';
    const descriptor = catalog.find((platform) => platform.platform === initialPlatform);
    setWizardOpen(true);
    setReauthId(undefined);
    setWizardPlatform(initialPlatform);
    setWizardMethodId(initialMethodId(descriptor));
    setWizardValues({});
    setWizardFieldErrors({});
    setWizardError(undefined);
    setWizardBusy(false);
    setWizardStep(undefined);
  };

  const closeWizard = (): void => {
    if (wizardBusy) {
      return;
    }
    resetWizardState();
  };

  const handlePlatformChange = (platformKey: string): void => {
    const descriptor = catalog.find((platform) => platform.platform === platformKey);
    setWizardPlatform(platformKey);
    setWizardMethodId(initialMethodId(descriptor));
    setWizardValues({});
    setWizardFieldErrors({});
    setWizardError(undefined);
  };

  const handleMethodChange = (methodId: string): void => {
    setWizardMethodId(methodId);
    setWizardValues({});
    setWizardFieldErrors({});
    setWizardError(undefined);
  };

  const updateWizardValue = (key: string, value: string): void => {
    setWizardValues((current) => ({ ...current, [key]: value }));
    setWizardFieldErrors((current) => {
      if (!(key in current)) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const runStartConnect = async (
    platform: string,
    authMethod: string,
    credentials: Record<string, string> | undefined,
  ): Promise<void> => {
    setWizardBusy(true);
    setWizardError(undefined);
    try {
      const input: OpsStartConnectInput = {
        platform,
        authMethod,
        ...(credentials === undefined ? {} : { credentials }),
      };
      const result = await OpsStoresService.StartConnect(input);
      if (result !== undefined && result !== null) {
        setWizardStep(result);
        setWizardFieldErrors({});
      }
    } catch (cause) {
      setWizardError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setWizardBusy(false);
    }
  };

  const handleStartConnect = async (event?: FormEvent<HTMLFormElement>): Promise<void> => {
    if (event !== undefined) {
      event.preventDefault();
    }
    if (wizardBusy) {
      return;
    }
    if (selectedDescriptor === undefined) {
      setWizardError(t('opsStores.wizard.noPlatformSelected'));
      return;
    }
    if (!selectedDescriptor.available) {
      const reason =
        (selectedDescriptor.unavailableReason ?? '').trim() ||
        t('opsStores.catalog.unavailableFallback');
      setWizardError(t('opsStores.wizard.platformUnavailable', { reason }));
      return;
    }
    if (selectedMethod === undefined) {
      setWizardError(t('opsStores.wizard.selectAuthMethod'));
      return;
    }
    setWizardError(undefined);
    const fields = selectedMethod.kind === 'oauth' ? [] : (selectedMethod.fields ?? []);
    if (fields.length > 0) {
      const errors = validateFields(fields, wizardValues, t);
      if (Object.keys(errors).length > 0) {
        setWizardFieldErrors(errors);
        return;
      }
    } else {
      setWizardFieldErrors({});
    }
    const credentials = fields.length > 0 ? collectFieldValues(fields, wizardValues) : undefined;
    await runStartConnect(selectedDescriptor.platform, selectedMethod.id, credentials);
  };

  const runReauthorize = async (connectionId: string): Promise<void> => {
    setWizardBusy(true);
    setWizardError(undefined);
    try {
      const result = await OpsStoresService.ReauthorizeConnection({ id: connectionId });
      if (result !== undefined && result !== null) {
        setWizardStep(result);
      }
    } catch (cause) {
      setWizardError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setWizardBusy(false);
    }
  };

  const handleReauthorize = async (connection: OpsConnection): Promise<void> => {
    clearFeedback();
    const descriptor = catalog.find((platform) => platform.platform === connection.platform);
    const methods = descriptor?.authMethods ?? [];
    const matched =
      methods.find((method) => method.id === connection.authMethod) ??
      (methods.length === 1 ? methods[0] : undefined);
    setWizardOpen(true);
    setReauthId(connection.id);
    setWizardPlatform(connection.platform ?? '');
    setWizardMethodId(matched?.id ?? '');
    setWizardValues({});
    setWizardFieldErrors({});
    setWizardError(undefined);
    setWizardStep(undefined);
    await runReauthorize(connection.id);
  };

  const handleContinueCredentials = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (wizardStep === undefined || wizardBusy) {
      return;
    }
    const fields = wizardStep.fields ?? selectedMethod?.fields ?? [];
    if (fields.length > 0) {
      const errors = validateFields(fields, wizardValues, t);
      if (Object.keys(errors).length > 0) {
        setWizardFieldErrors(errors);
        return;
      }
    }
    setWizardFieldErrors({});
    setWizardError(undefined);
    setWizardBusy(true);
    try {
      const values = collectFieldValues(fields, wizardValues);
      const next = await OpsStoresService.ContinueConnect({
        flowId: wizardStep.flowId,
        values,
      });
      if (next !== undefined && next !== null) {
        setWizardStep(next);
      }
    } catch (cause) {
      setWizardError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setWizardBusy(false);
    }
  };

  const handleSelectOption = async (selectedOption: string): Promise<void> => {
    if (wizardStep === undefined || wizardBusy) {
      return;
    }
    setWizardError(undefined);
    setWizardBusy(true);
    try {
      const next = await OpsStoresService.ContinueConnect({
        flowId: wizardStep.flowId,
        selectedOption,
      });
      if (next !== undefined && next !== null) {
        setWizardStep(next);
      }
    } catch (cause) {
      setWizardError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setWizardBusy(false);
    }
  };

  const handleCancelFlow = async (): Promise<void> => {
    if (wizardStep === undefined) {
      closeWizard();
      return;
    }
    if (wizardBusy) {
      return;
    }
    setWizardBusy(true);
    setWizardError(undefined);
    let cancelled = true;
    try {
      const result = await OpsStoresService.CancelConnect({ flowId: wizardStep.flowId });
      if (result === false) {
        cancelled = false;
        setWizardError(t('opsStores.wizard.cancelFailed'));
      }
    } catch (cause) {
      cancelled = false;
      setWizardError(errorMessage(cause, t('opsStores.wizard.cancelFailed')));
    } finally {
      setWizardBusy(false);
    }
    if (!cancelled) {
      return;
    }
    resetWizardState();
    setNotice(t('opsStores.wizard.cancelledNotice'));
  };

  const handleRetryFlow = async (): Promise<void> => {
    if (wizardBusy) {
      return;
    }
    if (reauthId !== undefined) {
      await runReauthorize(reauthId);
      return;
    }
    await handleStartConnect();
  };

  const openEdit = (connection: OpsConnection): void => {
    clearFeedback();
    setPendingDeleteId(undefined);
    setEditConnection(connection);
    setEditName(connection.shopName ?? '');
    setEditError(undefined);
  };

  const closeEdit = (): void => {
    if (editSaving) {
      return;
    }
    setEditConnection(undefined);
    setEditName('');
    setEditError(undefined);
  };

  const openCredentials = (connection: OpsConnection): void => {
    clearFeedback();
    setPendingDeleteId(undefined);
    setCredentialsConnection(connection);
    setCredentialsValues({});
    setCredentialsFieldErrors({});
    setCredentialsError(undefined);
  };

  const closeCredentials = (): void => {
    if (credentialsSaving) {
      return;
    }
    setCredentialsConnection(undefined);
    setCredentialsValues({});
    setCredentialsFieldErrors({});
    setCredentialsError(undefined);
  };

  const updateCredentialsValue = (key: string, value: string): void => {
    setCredentialsValues((current) => ({ ...current, [key]: value }));
    setCredentialsFieldErrors((current) => {
      if (!(key in current)) {
        return current;
      }
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const handleCredentialsSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (credentialsConnection === undefined || credentialsSaving) {
      return;
    }
    const values = collectFieldValues(credentialsFields, credentialsValues);
    if (Object.keys(values).length === 0) {
      setCredentialsError(t('opsStores.credentials.empty'));
      return;
    }
    setCredentialsError(undefined);
    setCredentialsFieldErrors({});
    setCredentialsSaving(true);
    try {
      await OpsStoresService.UpdateConnectionCredentials({
        id: credentialsConnection.id,
        values,
      });
      const savedName = connectionName(credentialsConnection, t('opsStores.table.emptyValue'));
      setCredentialsConnection(undefined);
      setCredentialsValues({});
      setCredentialsFieldErrors({});
      setCredentialsError(undefined);
      setNotice(t('opsStores.credentials.success', { name: savedName }));
      await refetch();
    } catch (cause) {
      setCredentialsError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setCredentialsSaving(false);
    }
  };

  const handleEditSave = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (editConnection === undefined || editSaving) {
      return;
    }
    const shopName = editName.trim();
    if (shopName === '') {
      setEditError(t('opsStores.form.requiredShopName'));
      return;
    }
    setEditError(undefined);
    setEditSaving(true);
    try {
      const updated = await OpsStoresService.UpdateConnection({
        id: editConnection.id,
        shopName,
      });
      const savedName = connectionName(updated ?? { ...editConnection, shopName }, shopName);
      setEditConnection(undefined);
      setEditName('');
      setNotice(t('opsStores.saveSuccess', { name: savedName }));
      await refetch();
    } catch (cause) {
      setEditError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setEditSaving(false);
    }
  };

  const handleVerify = async (connection: OpsConnection): Promise<void> => {
    clearFeedback();
    setPendingDeleteId(undefined);
    setBusy(`verify:${connection.id}`);
    try {
      const verified = await OpsStoresService.VerifyConnection({ id: connection.id });
      const result = verified ?? connection;
      const resultStatus = connectionStatusKey(result.status);
      const name = connectionName(result, t('opsStores.table.emptyValue'));
      if (resultStatus === 'connected' || resultStatus === '') {
        setFeedback({
          kind: 'success',
          title: t('opsStores.verify.successTitle'),
          message: t('opsStores.verify.successMessage', { name }),
        });
      } else {
        const reason =
          redactFailureReason(
            typeof result.lastError === 'string' ? result.lastError : undefined,
          ) ?? '';
        const statusLabel = connectionStatusLabel(result.status, t) || resultStatus;
        setFeedback({
          kind: 'error',
          title: t('opsStores.verify.failedTitle'),
          message:
            reason === ''
              ? t('opsStores.verify.failedMessageNoReason', { name, status: statusLabel })
              : t('opsStores.verify.failedMessage', {
                  name,
                  status: statusLabel,
                  reason,
                }),
        });
      }
      await refetch();
    } catch (cause) {
      setActionError(errorMessage(cause, t('opsStores.errorFallback')));
    } finally {
      setBusy(undefined);
    }
  };

  const handleDelete = async (connection: OpsConnection): Promise<void> => {
    clearFeedback();
    setBusy(`delete:${connection.id}`);
    try {
      const deleted = await OpsStoresService.DeleteConnection({ id: connection.id });
      if (deleted === false) {
        setActionError(t('opsStores.deleteFailed'));
        return;
      }
      setPendingDeleteId(undefined);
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

  const resetActionStates = (): void => {
    setPendingDeleteId(undefined);
  };

  const stepStatus = (wizardStep?.status ?? '').trim().toLowerCase();
  const stepType = (wizardStep?.stepType ?? '').trim().toLowerCase();
  const stepFailed = wizardStep !== undefined && isStepFailed(wizardStep);
  const stepCompleted = wizardStep !== undefined && isStepCompleted(wizardStep);
  const failedCode = wizardStep?.errorCode?.trim() ?? '';
  const failedMessage =
    redactFailureReason(
      typeof wizardStep?.errorMessage === 'string' ? wizardStep.errorMessage : undefined,
    ) ?? '';
  const failureTokens = `${stepStatus} ${stepType} ${failedCode.toLowerCase()}`;
  const failureIsTimeout = /timeout|expired/.test(failureTokens);
  const failureIsCancelled = /cancel/.test(failureTokens);

  const renderScopes = (scopes: string[] | null | undefined) => {
    const list = scopes ?? [];
    if (list.length === 0) {
      return <p className="text-sm text-muted-foreground">{t('opsStores.wizard.noScopes')}</p>;
    }
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium text-foreground">{t('opsStores.wizard.scopes')}</p>
        <div className="flex flex-wrap gap-1.5">
          {list.map((scope) => (
            <Badge key={scope} variant="outline">
              {scope}
            </Badge>
          ))}
        </div>
      </div>
    );
  };

  const renderConfigureStep = () => {
    if (catalog.length === 0) {
      return (
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">{t('opsStores.wizard.noPlatforms')}</p>
          <div>
            <Button type="button" variant="outline" size="sm" onClick={closeWizard}>
              {t('opsStores.wizard.close')}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="wizard-platform">{t('opsStores.wizard.platform')}</Label>
          <select
            id="wizard-platform"
            className={NATIVE_SELECT_CLASS}
            value={wizardPlatform}
            disabled={wizardBusy}
            onChange={(event) => handlePlatformChange(event.target.value)}
          >
            <option value="">{t('opsStores.wizard.selectPlatform')}</option>
            {catalog.map((platform) => (
              <option
                key={platform.platform}
                value={platform.platform}
                disabled={!platform.available}
              >
                {platform.available
                  ? platform.displayName
                  : `${platform.displayName} (${t('opsStores.catalog.unavailable')})`}
              </option>
            ))}
          </select>
        </div>

        {selectedDescriptor === undefined ? (
          <p className="text-sm text-muted-foreground">
            {t('opsStores.wizard.noPlatformSelected')}
          </p>
        ) : !selectedDescriptor.available ? (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('opsStores.catalog.unavailable')}</AlertTitle>
            <AlertDescription>
              {t('opsStores.wizard.platformUnavailable', {
                reason:
                  (selectedDescriptor.unavailableReason ?? '').trim() ||
                  t('opsStores.catalog.unavailableFallback'),
              })}
            </AlertDescription>
          </Alert>
        ) : authMethods.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('opsStores.wizard.noAuthMethods')}</p>
        ) : (
          <>
            {authMethods.length > 1 ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm font-medium text-foreground">
                  {t('opsStores.wizard.authMethod')}
                </legend>
                <div className="flex flex-col gap-2">
                  {authMethods.map((method) => (
                    <label
                      key={method.id}
                      className="flex cursor-pointer items-start gap-2 rounded-lg border border-border p-3 text-sm"
                    >
                      <input
                        type="radio"
                        name="wizard-auth-method"
                        value={method.id}
                        checked={selectedMethod?.id === method.id}
                        disabled={wizardBusy}
                        onChange={() => handleMethodChange(method.id)}
                      />
                      <span className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">{method.label}</span>
                        <Badge variant="outline">{methodKindLabel(method.kind, t)}</Badge>
                      </span>
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : selectedMethod === undefined ? null : (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium text-foreground">{selectedMethod.label}</span>
                <Badge variant="outline">{methodKindLabel(selectedMethod.kind, t)}</Badge>
              </div>
            )}

            {selectedMethod === undefined ? (
              <p className="text-sm text-muted-foreground">
                {t('opsStores.wizard.selectAuthMethod')}
              </p>
            ) : (
              <>
                {typeof selectedMethod.helpText === 'string' &&
                selectedMethod.helpText.trim() !== '' ? (
                  <p className="text-sm text-muted-foreground">{selectedMethod.helpText}</p>
                ) : null}

                {selectedMethod.kind === 'oauth' ? (
                  <div className="flex flex-col gap-3">
                    <p className="text-sm text-muted-foreground">
                      {t('opsStores.wizard.oauthHint')}
                    </p>
                    {renderScopes(selectedMethod.scopes)}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        disabled={wizardBusy}
                        onClick={() => void handleStartConnect()}
                      >
                        {wizardBusy
                          ? t('opsStores.wizard.connecting')
                          : t('opsStores.wizard.authorizeInBrowser')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={wizardBusy}
                        onClick={closeWizard}
                      >
                        {t('opsStores.wizard.cancel')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <form
                    noValidate
                    className="flex flex-col gap-4"
                    onSubmit={(event) => void handleStartConnect(event)}
                  >
                    {selectedMethod.kind === 'credentials' ? (
                      <p className="text-sm text-muted-foreground">
                        {t('opsStores.wizard.credentialsHint')}
                      </p>
                    ) : null}
                    {(selectedMethod.fields ?? []).length > 0 ? (
                      <DynamicFields
                        fields={selectedMethod.fields ?? []}
                        values={wizardValues}
                        errors={wizardFieldErrors}
                        onChange={updateWizardValue}
                        disabled={wizardBusy}
                        idPrefix="wizard-connect"
                      />
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {t('opsStores.wizard.noCredentialFields')}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      <Button type="submit" size="sm" disabled={wizardBusy}>
                        {wizardBusy
                          ? t('opsStores.wizard.connecting')
                          : t('opsStores.wizard.connect')}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={wizardBusy}
                        onClick={closeWizard}
                      >
                        {t('opsStores.wizard.cancel')}
                      </Button>
                    </div>
                  </form>
                )}
              </>
            )}
          </>
        )}
      </div>
    );
  };

  const renderStep = (step: OpsConnectStep) => {
    if (stepCompleted) {
      return (
        <p role="status" className="text-sm text-muted-foreground">
          {t('opsStores.wizard.completed')}
        </p>
      );
    }
    if (stepFailed) {
      return (
        <div className="flex flex-col gap-3">
          <Alert variant="destructive">
            <CircleAlert />
            <AlertTitle>{t('opsStores.wizard.failed')}</AlertTitle>
            <AlertDescription>
              <div className="flex flex-col gap-1">
                {failedCode !== '' ? (
                  <p>
                    <span className="font-medium">{t('opsStores.wizard.errorCode')}:</span>{' '}
                    {failedCode}
                  </p>
                ) : null}
                {failedMessage !== '' || failedCode !== '' ? (
                  <p>{failedMessage !== '' ? failedMessage : failedCode}</p>
                ) : (
                  <p>{t('opsStores.errorFallback')}</p>
                )}
                {failureIsTimeout ? <p>{t('opsStores.wizard.timeoutHint')}</p> : null}
                {failureIsCancelled ? <p>{t('opsStores.wizard.cancelledHint')}</p> : null}
              </div>
            </AlertDescription>
          </Alert>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              disabled={wizardBusy}
              onClick={() => void handleRetryFlow()}
            >
              {wizardBusy ? t('opsStores.wizard.connecting') : t('opsStores.wizard.retry')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={wizardBusy}
              onClick={closeWizard}
            >
              {t('opsStores.wizard.close')}
            </Button>
          </div>
        </div>
      );
    }
    if (
      stepType === 'credentials' ||
      stepStatus === 'awaiting_credentials' ||
      stepStatus === 'credentials'
    ) {
      const fields = step.fields ?? selectedMethod?.fields ?? [];
      return (
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(event) => void handleContinueCredentials(event)}
        >
          <p className="text-sm text-muted-foreground">
            {t('opsStores.wizard.credentialsStepHint')}
          </p>
          <DynamicFields
            fields={fields}
            values={wizardValues}
            errors={wizardFieldErrors}
            onChange={updateWizardValue}
            disabled={wizardBusy}
            idPrefix="wizard-step"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={wizardBusy}>
              {wizardBusy
                ? t('opsStores.wizard.connecting')
                : t('opsStores.wizard.submitCredentials')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={wizardBusy}
              onClick={() => void handleCancelFlow()}
            >
              {t('opsStores.wizard.cancel')}
            </Button>
          </div>
        </form>
      );
    }
    if (stepType === 'oauth_authorize' || stepStatus === 'awaiting_oauth') {
      const authorizeUrl = (step.authorizeUrl ?? '').trim();
      return (
        <div className="flex flex-col gap-4">
          <div role="status" aria-live="polite" className="flex flex-col gap-2">
            <p className="text-sm text-muted-foreground">{t('opsStores.wizard.waitingOAuth')}</p>
          </div>
          {renderScopes(step.scopes ?? selectedMethod?.scopes)}
          {authorizeUrl !== '' ? (
            <div>
              <Button type="button" size="sm" onClick={() => openAuthorizeInBrowser(authorizeUrl)}>
                {t('opsStores.wizard.openAuthorizeUrl')}
              </Button>
            </div>
          ) : null}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={wizardBusy}
              onClick={() => void handleCancelFlow()}
            >
              {t('opsStores.wizard.cancelFlow')}
            </Button>
          </div>
        </div>
      );
    }
    if (stepType === 'select_option' || stepStatus === 'awaiting_option') {
      const options = step.options ?? [];
      return (
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <p className="text-sm font-medium text-foreground">
              {t('opsStores.wizard.selectOption')}
            </p>
            <p className="text-sm text-muted-foreground">
              {t('opsStores.wizard.selectOptionDescription')}
            </p>
          </div>
          {options.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('opsStores.wizard.noOptions')}</p>
          ) : (
            <div className="flex flex-col items-start gap-2">
              {options.map((option) => (
                <Button
                  key={option.value}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={wizardBusy}
                  onClick={() => void handleSelectOption(option.value)}
                >
                  {option.label}
                </Button>
              ))}
            </div>
          )}
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={wizardBusy}
              onClick={() => void handleCancelFlow()}
            >
              {t('opsStores.wizard.cancel')}
            </Button>
          </div>
        </div>
      );
    }
    if (stepType === 'verify' || stepStatus === 'awaiting_verify') {
      return (
        <div className="flex flex-col gap-4">
          <p role="status" className="text-sm text-muted-foreground">
            {t('opsStores.wizard.verifying')}
          </p>
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={wizardBusy}
              onClick={() => void handleCancelFlow()}
            >
              {t('opsStores.wizard.cancel')}
            </Button>
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-3">
        <Alert>
          <AlertDescription>
            {t('opsStores.wizard.unknownStep', {
              status: (step.status || step.stepType || t('opsStores.table.emptyValue')).trim(),
            })}
          </AlertDescription>
        </Alert>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={wizardBusy}
            onClick={() => void handleCancelFlow()}
          >
            {t('opsStores.wizard.cancel')}
          </Button>
        </div>
      </div>
    );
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
            <Button
              size="sm"
              disabled={catalogQuery.isLoading || availablePlatforms.length === 0}
              onClick={() => openWizard()}
            >
              {t('opsStores.connectStore')}
            </Button>
          </>
        }
      />

      <Card size="sm">
        <CardContent>
          <div className="max-w-xs">
            <SelectField
              id="stores-platform-filter"
              label={t('opsStores.filter.platform')}
              value={platformFilter}
              options={platformFilterOptions}
              onValueChange={(value) => {
                setPlatformFilter(value);
                setPageIndex(0);
              }}
            />
          </div>
        </CardContent>
      </Card>

      {notice !== undefined ? (
        <Alert>
          <CircleCheck />
          <AlertTitle>{t('opsStores.connections.title')}</AlertTitle>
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
          {feedback.kind === 'error' ? <CircleAlert /> : <CircleCheck />}
          <AlertTitle>{feedback.title}</AlertTitle>
          <AlertDescription>{feedback.message}</AlertDescription>
        </Alert>
      ) : null}

      {wizardOpen ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>
              {reauthId === undefined
                ? t('opsStores.wizard.title')
                : t('opsStores.wizard.reauthTitle')}
            </CardTitle>
            <CardDescription>
              {reauthId === undefined
                ? t('opsStores.wizard.description')
                : t('opsStores.wizard.reauthDescription')}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {wizardError !== undefined ? (
              <Alert variant="destructive">
                <CircleAlert />
                <AlertTitle>{t('opsStores.actionError')}</AlertTitle>
                <AlertDescription>{wizardError}</AlertDescription>
              </Alert>
            ) : null}
            {wizardStep !== undefined ? (
              renderStep(wizardStep)
            ) : reauthId !== undefined ? (
              <div className="flex flex-col gap-3">
                <p className="text-sm text-muted-foreground">
                  {wizardBusy
                    ? t('opsStores.wizard.starting')
                    : t('opsStores.wizard.reauthPending')}
                </p>
                {!wizardBusy ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button type="button" size="sm" onClick={() => void runReauthorize(reauthId)}>
                      {t('opsStores.wizard.retry')}
                    </Button>
                    <Button type="button" variant="outline" size="sm" onClick={closeWizard}>
                      {t('opsStores.wizard.close')}
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              renderConfigureStep()
            )}
          </CardContent>
        </Card>
      ) : null}

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('opsStores.catalog.title')}</CardTitle>
          <CardDescription>{t('opsStores.catalog.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {catalogError !== undefined ? (
            <Alert variant="destructive">
              <CircleAlert />
              <AlertTitle>{t('opsStores.catalog.error')}</AlertTitle>
              <AlertDescription>
                <p>{catalogError}</p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-2"
                  onClick={() => void refetchCatalog()}
                >
                  {t('opsStores.retry')}
                </Button>
              </AlertDescription>
            </Alert>
          ) : null}
          {catalogQuery.isLoading ? (
            <LoadingState label={t('opsStores.catalog.loading')} rows={2} />
          ) : null}
          {!catalogQuery.isLoading && catalogError === undefined && catalog.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('opsStores.catalog.empty')}</p>
          ) : null}
          {!catalogQuery.isLoading && catalog.length > 0 ? (
            <div className="grid gap-3 md:grid-cols-2">
              {catalog.map((platform) => {
                const enabledCapabilities = CAPABILITY_KEYS.filter(
                  (key) => platform.capabilities?.[key] === true,
                );
                const methods = platform.authMethods ?? [];
                const reason =
                  (platform.unavailableReason ?? '').trim() ||
                  t('opsStores.catalog.unavailableFallback');
                return (
                  <div
                    key={platform.platform}
                    className="flex flex-col gap-3 rounded-lg border border-border p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-foreground">
                        {platform.displayName}
                      </h3>
                      <Badge variant={platform.available ? 'secondary' : 'destructive'}>
                        {platform.available
                          ? t('opsStores.catalog.available')
                          : t('opsStores.catalog.unavailable')}
                      </Badge>
                    </div>
                    {!platform.available ? (
                      <p className="text-sm text-destructive">{reason}</p>
                    ) : null}
                    <div className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        {t('opsStores.catalog.authMethods')}
                      </span>
                      {methods.length === 0 ? (
                        <span className="text-xs text-muted-foreground">
                          {t('opsStores.catalog.noAuthMethods')}
                        </span>
                      ) : (
                        <ul className="flex flex-col gap-1">
                          {methods.map((method) => (
                            <li
                              key={method.id}
                              className="flex flex-wrap items-center gap-1.5 text-sm"
                            >
                              <span>{method.label}</span>
                              <Badge variant="outline">{methodKindLabel(method.kind, t)}</Badge>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-xs font-medium text-muted-foreground">
                        {t('opsStores.catalog.capabilities')}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {enabledCapabilities.length === 0 ? (
                          <span className="text-xs text-muted-foreground">
                            {t('opsStores.capability.none')}
                          </span>
                        ) : (
                          enabledCapabilities.map((key) => (
                            <Badge key={key} variant="secondary">
                              {key}
                            </Badge>
                          ))
                        )}
                      </div>
                    </div>
                    <div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!platform.available}
                        onClick={() => openWizard(platform.platform)}
                      >
                        {t('opsStores.catalog.connectPlatform', { name: platform.displayName })}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {editConnection !== undefined ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('opsStores.form.editTitle')}</CardTitle>
            <CardDescription>{t('opsStores.form.editDescription')}</CardDescription>
          </CardHeader>
          <form noValidate onSubmit={(event) => void handleEditSave(event)}>
            <CardContent className="flex flex-col gap-4">
              {editError !== undefined ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t('opsStores.actionError')}</AlertTitle>
                  <AlertDescription>{editError}</AlertDescription>
                </Alert>
              ) : null}
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="connection-shop-name">{t('opsStores.form.shopName')}</Label>
                <Input
                  id="connection-shop-name"
                  value={editName}
                  placeholder={t('opsStores.form.shopNamePlaceholder')}
                  autoComplete="off"
                  disabled={editSaving}
                  onChange={(event) => setEditName(event.target.value)}
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" disabled={editSaving}>
                  {editSaving ? t('opsStores.form.saving') : t('opsStores.form.save')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={editSaving}
                  onClick={closeEdit}
                >
                  {t('opsStores.wizard.cancel')}
                </Button>
              </div>
            </CardContent>
          </form>
        </Card>
      ) : null}

      {credentialsConnection !== undefined ? (
        <Card size="sm">
          <CardHeader>
            <CardTitle>{t('opsStores.credentials.title')}</CardTitle>
            <CardDescription>
              {t('opsStores.credentials.descriptionNamed', {
                name: connectionName(credentialsConnection, t('opsStores.table.emptyValue')),
              })}
            </CardDescription>
          </CardHeader>
          <form noValidate onSubmit={(event) => void handleCredentialsSave(event)}>
            <CardContent className="flex flex-col gap-4">
              {credentialsError !== undefined ? (
                <Alert variant="destructive">
                  <CircleAlert />
                  <AlertTitle>{t('opsStores.actionError')}</AlertTitle>
                  <AlertDescription>{credentialsError}</AlertDescription>
                </Alert>
              ) : null}
              {credentialsFields.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t('opsStores.credentials.noFields')}
                </p>
              ) : (
                <>
                  <DynamicFields
                    fields={credentialsFields}
                    values={credentialsValues}
                    errors={credentialsFieldErrors}
                    onChange={updateCredentialsValue}
                    disabled={credentialsSaving}
                    idPrefix="credentials-update"
                  />
                  {credentialsFields.some((field) => field.secret) ? (
                    <p className="text-xs text-muted-foreground">
                      {t('opsStores.credentials.secretKeepHint')}
                    </p>
                  ) : null}
                </>
              )}
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  disabled={credentialsSaving || credentialsFields.length === 0}
                >
                  {credentialsSaving
                    ? t('opsStores.credentials.saving')
                    : t('opsStores.credentials.save')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={credentialsSaving}
                  onClick={closeCredentials}
                >
                  {t('opsStores.wizard.cancel')}
                </Button>
              </div>
            </CardContent>
          </form>
        </Card>
      ) : null}

      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-semibold text-foreground">
            {t('opsStores.connections.title')}
          </h2>
          <p className="text-sm text-muted-foreground">{t('opsStores.connections.description')}</p>
        </div>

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
          <div className="overflow-x-auto rounded-lg border border-border">
            <Table aria-label={t('opsStores.table.aria')}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('opsStores.table.platform')}</TableHead>
                  <TableHead>{t('opsStores.table.shop')}</TableHead>
                  <TableHead>{t('opsStores.table.externalId')}</TableHead>
                  <TableHead>{t('opsStores.table.marketplace')}</TableHead>
                  <TableHead>{t('opsStores.table.authMethod')}</TableHead>
                  <TableHead>{t('opsStores.table.status')}</TableHead>
                  <TableHead>{t('opsStores.table.capabilities')}</TableHead>
                  <TableHead>{t('opsStores.table.credentials')}</TableHead>
                  <TableHead>{t('opsStores.table.lastVerifiedAt')}</TableHead>
                  <TableHead>{t('opsStores.table.lastError')}</TableHead>
                  <TableHead>{t('opsStores.table.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {connections.map((connection) => {
                  const name = connectionName(connection, t('opsStores.table.emptyValue'));
                  const emptyValue = t('opsStores.table.emptyValue');
                  const status = (connection.status ?? '').trim();
                  const normalizedStatus = connectionStatusKey(status);
                  const statusLabel = connectionStatusLabel(status, t);
                  const hasCredentials = connection.hasCredentials === true;
                  const lastError =
                    typeof connection.lastError === 'string'
                      ? redactFailureReason(connection.lastError)
                      : undefined;
                  const hasAnyCapability = CAPABILITY_KEYS.some(
                    (key) => connection.capabilities?.[key] === true,
                  );
                  const rowBusy = busy !== undefined || editSaving || credentialsSaving;
                  const credentialsEditable = isCredentialsConnection(connection, catalog);
                  const isPendingDelete = pendingDeleteId === connection.id;
                  return (
                    <TableRow key={connection.id} data-status={normalizedStatus}>
                      <TableCell>
                        {platformLabel((connection.platform ?? '').trim(), catalog) || emptyValue}
                      </TableCell>
                      <TableCell>{(connection.shopName ?? '').trim() || emptyValue}</TableCell>
                      <TableCell>
                        {(connection.shopExternalId ?? '').trim() || emptyValue}
                      </TableCell>
                      <TableCell>{(connection.marketplace ?? '').trim() || emptyValue}</TableCell>
                      <TableCell>{(connection.authMethod ?? '').trim() || emptyValue}</TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          {status === '' ? (
                            <span>{emptyValue}</span>
                          ) : (
                            <Badge variant={statusBadgeVariant(status)}>{statusLabel}</Badge>
                          )}
                          {normalizedStatus === 'needs_reauth' ? (
                            <span className="text-xs text-destructive">
                              {t('opsStores.status.needsReauthHint')}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex max-w-xs flex-wrap items-center gap-1">
                          {CAPABILITY_KEYS.map((key: CapabilityKey) => {
                            const enabled = connection.capabilities?.[key] === true;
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
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          <Badge variant={hasCredentials ? 'secondary' : 'destructive'}>
                            {hasCredentials
                              ? t('opsStores.token.present')
                              : t('opsStores.token.missing')}
                          </Badge>
                          {!hasCredentials ? (
                            <span className="text-xs text-destructive">
                              {t('opsStores.token.missingHint')}
                            </span>
                          ) : null}
                        </div>
                      </TableCell>
                      <TableCell>
                        {(connection.lastVerifiedAt ?? '').trim() || emptyValue}
                      </TableCell>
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
                          {isPendingDelete ? (
                            <>
                              <Button
                                variant="destructive"
                                size="xs"
                                aria-label={t('opsStores.action.confirmDeleteNamed', { name })}
                                disabled={rowBusy}
                                onClick={() => void handleDelete(connection)}
                              >
                                {t('opsStores.action.confirmDelete')}
                              </Button>
                              <Button
                                variant="outline"
                                size="xs"
                                disabled={rowBusy}
                                onClick={() => setPendingDeleteId(undefined)}
                              >
                                {t('opsStores.action.cancel')}
                              </Button>
                            </>
                          ) : (
                            <>
                              {credentialsEditable ? (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  aria-label={t('opsStores.action.updateCredentialsNamed', {
                                    name,
                                  })}
                                  disabled={rowBusy}
                                  onClick={() => openCredentials(connection)}
                                >
                                  {t('opsStores.action.updateCredentials')}
                                </Button>
                              ) : null}
                              <Button
                                variant="outline"
                                size="xs"
                                aria-label={t('opsStores.action.editNamed', { name })}
                                disabled={rowBusy}
                                onClick={() => openEdit(connection)}
                              >
                                {t('opsStores.action.edit')}
                              </Button>
                              <Button
                                variant="outline"
                                size="xs"
                                aria-label={t('opsStores.action.verifyNamed', { name })}
                                disabled={rowBusy}
                                onClick={() => {
                                  resetActionStates();
                                  void handleVerify(connection);
                                }}
                              >
                                {t('opsStores.action.verify')}
                              </Button>
                              {normalizedStatus === 'needs_reauth' ? (
                                <Button
                                  variant="outline"
                                  size="xs"
                                  aria-label={t('opsStores.action.reauthorizeNamed', { name })}
                                  disabled={rowBusy}
                                  onClick={() => void handleReauthorize(connection)}
                                >
                                  {t('opsStores.action.reauthorize')}
                                </Button>
                              ) : null}
                              <Button
                                variant="destructive"
                                size="xs"
                                aria-label={t('opsStores.action.deleteNamed', { name })}
                                disabled={rowBusy}
                                onClick={() => {
                                  clearFeedback();
                                  setPendingDeleteId(connection.id);
                                }}
                              >
                                {t('opsStores.action.delete')}
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        ) : null}

        {!connectionsQuery.isLoading && queryError === undefined ? (
          <OpsPagination
            page={pageIndex + 1}
            pageSize={pageSize}
            total={total}
            hasPrevious={pageIndex > 0}
            hasNext={(pageIndex + 1) * pageSize < total}
            onPrevious={() => setPageIndex((current) => Math.max(0, current - 1))}
            onNext={() => setPageIndex((current) => current + 1)}
            onPageSizeChange={(nextPageSize) => {
              setPageSize(nextPageSize);
              setPageIndex(0);
            }}
          />
        ) : null}
      </div>
    </PageShell>
  );
}
