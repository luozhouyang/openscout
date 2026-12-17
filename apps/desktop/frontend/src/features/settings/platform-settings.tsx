import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Badge } from '@openscout/ui/components/badge';
import { Button } from '@openscout/ui/components/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@openscout/ui/components/card';
import { Input } from '@openscout/ui/components/input';
import { Skeleton } from '@openscout/ui/components/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@openscout/ui/components/table';
import type { Platform } from '@openscout/contracts';
import { CircleAlert, CircleCheck, CircleMinus, Store } from 'lucide-react';
import { useId, useState } from 'react';

import { EmptyState } from '../../components/empty-state';
import { PageHeader } from '../../components/page-header';
import { PageShell } from '../../components/page-shell';
import { useBindingQuery } from '../../hooks/use-binding-query';
import { useT } from '../../i18n';
import { PlatformsService } from '../../lib/bindings';
import { isBindingError } from '../../lib/errors';

const CAPABILITY_COLUMNS = [
  'searchProducts',
  'getProductDetail',
  'getSellerDetail',
  'getReviews',
  'getSearchMetrics',
  'getSalesMetrics',
] as const;

type CapabilityKey = (typeof CAPABILITY_COLUMNS)[number];

interface DocumentedPlatform {
  readonly key: string;
  readonly label: string;
  readonly capabilities: Readonly<Record<CapabilityKey, boolean>>;
  readonly limitationKey: string;
}

/**
 * Documented connector capabilities, mirroring
 * `packages/connectors/src/{etsy,temu,amazon}/capabilities.ts`. This is a
 * static reference matrix, not live platform status: the database owns the
 * enabled flag and a missing capability means the connector reports
 * `unsupported` rather than inferring a value from scraped counts.
 */
const DOCUMENTED_PLATFORMS: readonly DocumentedPlatform[] = [
  {
    key: 'etsy',
    label: 'Etsy',
    capabilities: {
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    },
    limitationKey: 'settings.platforms.limitation.etsy',
  },
  {
    key: 'temu',
    label: 'Temu',
    capabilities: {
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    },
    limitationKey: 'settings.platforms.limitation.temu',
  },
  {
    key: 'amazon',
    label: 'Amazon',
    capabilities: {
      searchProducts: true,
      getProductDetail: true,
      getSellerDetail: true,
      getReviews: true,
      getSearchMetrics: false,
      getSalesMetrics: false,
    },
    limitationKey: 'settings.platforms.limitation.amazon',
  },
];

interface ActionError {
  code?: string;
  message: string;
}

function toActionError(error: unknown, fallback: string): ActionError {
  if (isBindingError(error)) {
    return {
      code: error.code,
      message: error.message === '' ? error.code : error.message,
    };
  }
  if (error instanceof Error && error.message !== '') {
    const code = (error as { code?: unknown }).code;
    return {
      ...(typeof code === 'string' ? { code } : {}),
      message: error.message,
    };
  }
  return { message: fallback };
}

function PlatformRow({
  platform,
  togglePending,
  renamePending,
  onToggle,
  onRename,
}: {
  platform: Platform;
  togglePending: boolean;
  renamePending: boolean;
  onToggle: (platform: Platform) => void;
  onRename: (platform: Platform, displayName: string) => Promise<boolean>;
}) {
  const t = useT();
  const inputId = useId();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(platform.displayName);
  const [validationError, setValidationError] = useState<string | undefined>(undefined);
  const busy = togglePending || renamePending;

  const beginEditing = (): void => {
    setDraft(platform.displayName);
    setValidationError(undefined);
    setEditing(true);
  };

  const cancelEditing = (): void => {
    setValidationError(undefined);
    setEditing(false);
  };

  const save = async (): Promise<void> => {
    const displayName = draft.trim();
    if (displayName.length === 0) {
      setValidationError(t('settings.platforms.rename.empty'));
      return;
    }
    const saved = await onRename(platform, displayName);
    if (saved) {
      setValidationError(undefined);
      setEditing(false);
    }
  };

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{platform.displayName}</CardTitle>
        <CardDescription>
          <code className="font-mono text-xs">{platform.name || platform.id}</code>
        </CardDescription>
        <CardAction>
          <Badge variant={platform.enabled ? 'default' : 'secondary'}>
            {platform.enabled
              ? t('settings.platforms.status.enabled')
              : t('settings.platforms.status.disabled')}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {editing ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <label htmlFor={inputId} className="text-sm font-medium">
              {t('settings.platforms.rename.label')}
            </label>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={inputId}
                aria-label={t('settings.platforms.rename.label')}
                value={draft}
                disabled={renamePending}
                onChange={(event) => {
                  setDraft(event.target.value);
                  setValidationError(undefined);
                }}
              />
              <Button type="submit" size="sm" disabled={renamePending}>
                {renamePending
                  ? t('settings.platforms.rename.saving')
                  : t('settings.platforms.rename.save')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={renamePending}
                onClick={cancelEditing}
              >
                {t('settings.platforms.rename.cancel')}
              </Button>
            </div>
            {validationError === undefined ? null : (
              <p role="alert" className="text-sm text-destructive">
                {validationError}
              </p>
            )}
          </form>
        ) : (
          <div>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              aria-label={t('settings.platforms.rename.editAria', {
                name: platform.displayName,
              })}
              onClick={beginEditing}
            >
              {t('settings.platforms.rename.edit')}
            </Button>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="max-w-md text-sm text-muted-foreground">
            {platform.enabled
              ? t('settings.platforms.row.enabled')
              : t('settings.platforms.row.disabled')}
          </p>
          <Button
            size="sm"
            variant={platform.enabled ? 'outline' : 'default'}
            disabled={busy}
            aria-pressed={platform.enabled}
            onClick={() => onToggle(platform)}
          >
            {togglePending
              ? t('settings.platforms.action.updating')
              : platform.enabled
                ? t('settings.platforms.action.disable', { name: platform.displayName })
                : t('settings.platforms.action.enable', { name: platform.displayName })}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function PlatformSettings() {
  const t = useT();
  const { data, error, isLoading, refetch } = useBindingQuery(['platforms', 'list'], () =>
    PlatformsService.ListPlatforms(),
  );
  const platforms = data ?? [];
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [renamePendingIds, setRenamePendingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [actionError, setActionError] = useState<ActionError | undefined>(undefined);

  const toggle = (platform: Platform): void => {
    setPendingIds((current) => {
      const next = new Set(current);
      next.add(platform.id);
      return next;
    });
    setActionError(undefined);
    void (async () => {
      try {
        await PlatformsService.SetPlatformEnabled({
          id: platform.id,
          enabled: !platform.enabled,
        });
        await refetch();
      } catch (caught) {
        setActionError(toActionError(caught, t('settings.platforms.actionError.fallback')));
      } finally {
        setPendingIds((current) => {
          const next = new Set(current);
          next.delete(platform.id);
          return next;
        });
      }
    })();
  };

  const rename = async (platform: Platform, displayName: string): Promise<boolean> => {
    setRenamePendingIds((current) => {
      const next = new Set(current);
      next.add(platform.id);
      return next;
    });
    setActionError(undefined);
    try {
      await PlatformsService.UpdatePlatform({ id: platform.id, displayName });
      await refetch();
      return true;
    } catch (caught) {
      setActionError(toActionError(caught, t('settings.platforms.actionError.fallback')));
      return false;
    } finally {
      setRenamePendingIds((current) => {
        const next = new Set(current);
        next.delete(platform.id);
        return next;
      });
    }
  };

  const enabledCount = platforms.filter((platform) => platform.enabled).length;

  return (
    <PageShell>
      <PageHeader
        title={t('settings.platforms.title')}
        description={t('settings.platforms.description')}
        actions={
          data === undefined || data === null ? null : (
            <Badge variant="outline">
              {t('settings.platforms.badge.enabledCount', {
                enabled: enabledCount,
                total: platforms.length,
              })}
            </Badge>
          )
        }
      />

      {error !== null && error !== undefined ? (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('settings.platforms.error.title')}</AlertTitle>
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

      {isLoading && (data === undefined || data === null) ? (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-24 w-full rounded-xl" />
        </div>
      ) : data === undefined || data === null ? null : platforms.length === 0 ? (
        <EmptyState
          icon={Store}
          title={t('settings.platforms.empty.title')}
          description={t('settings.platforms.empty.description')}
        />
      ) : (
        <section aria-label={t('settings.platforms.status.aria')} className="flex flex-col gap-3">
          {platforms.map((platform) => (
            <PlatformRow
              key={platform.id}
              platform={platform}
              togglePending={pendingIds.has(platform.id)}
              renamePending={renamePendingIds.has(platform.id)}
              onToggle={toggle}
              onRename={rename}
            />
          ))}
        </section>
      )}

      {actionError === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{actionError.code ?? t('settings.platforms.actionError.title')}</AlertTitle>
          <AlertDescription>{actionError.message}</AlertDescription>
        </Alert>
      )}

      <Card size="sm">
        <CardHeader>
          <CardTitle>{t('settings.platforms.matrix.title')}</CardTitle>
          <CardDescription>{t('settings.platforms.matrix.description')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              <CircleCheck aria-hidden="true" className="size-3.5" />
              {t('settings.platforms.matrix.supported')}
            </span>
            <span className="inline-flex items-center gap-1">
              <CircleMinus aria-hidden="true" className="size-3.5" />
              {t('settings.platforms.matrix.notSupported')}
            </span>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('settings.platforms.matrix.platform')}</TableHead>
                {CAPABILITY_COLUMNS.map((column) => (
                  <TableHead key={column}>{t(`settings.platforms.capability.${column}`)}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {DOCUMENTED_PLATFORMS.map((documented) => (
                <TableRow key={documented.key}>
                  <TableCell className="whitespace-normal">
                    <p className="font-medium">{documented.label}</p>
                    <p className="max-w-xs text-xs text-muted-foreground">
                      {t(documented.limitationKey)}
                    </p>
                  </TableCell>
                  {CAPABILITY_COLUMNS.map((column) => {
                    const supported = documented.capabilities[column];
                    return (
                      <TableCell key={column}>
                        <span className="inline-flex items-center">
                          {supported ? (
                            <CircleCheck aria-hidden="true" className="size-4 text-foreground" />
                          ) : (
                            <CircleMinus
                              aria-hidden="true"
                              className="size-4 text-muted-foreground"
                            />
                          )}
                          <span className="sr-only">
                            {supported
                              ? t('settings.platforms.matrix.supported')
                              : t('settings.platforms.matrix.notSupported')}
                          </span>
                        </span>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </PageShell>
  );
}
