import { DESKTOP_LAUNCH_URL, type SocialCaptureSessionRequest } from '@product-scout/contracts';
import { useEffect, useState } from 'react';
import { browser } from 'wxt/browser';

import { Badge } from '@product-scout/ui/components/badge';
import { Button } from '@product-scout/ui/components/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@product-scout/ui/components/card';
import { Progress } from '@product-scout/ui/components/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';

import { describeResponseError, describeUiError } from '../../src/errors';
import { useExtensionI18n, type Translate } from '../../src/i18n';
import {
  PLATFORM_CATALOG,
  type PlatformCatalogEntry,
  type PlatformId,
} from '../../platforms/catalog';
import { PLATFORM_STATUS_CHECK_MESSAGE } from '../../platforms/reporting';
import {
  defaultPlatformStatusTable,
  isAwaitingLogin,
  type PlatformStatus,
} from '../../platforms/status';
import { ensureSocialHostPermission } from '../../social/permissions';
import {
  INTERNAL_MESSAGE_TYPE,
  onStateChanged,
  sendInternalRequest,
  type ExtensionState,
} from '../../messaging/internal';
import type { TaskRecord, TaskStatus } from '../../storage/db';

const STATUS_LABEL_KEY: Record<TaskStatus, string> = {
  accepted: 'status.accepted',
  running: 'status.running',
  paused: 'status.paused',
  completed: 'status.completed',
  failed: 'status.failed',
  cancelled: 'status.cancelled',
};

const CONNECTION_LABEL_KEY: Record<ExtensionState['connection'], string> = {
  connected: 'connection.connected',
  connecting: 'connection.connecting',
  pairing: 'connection.pairing',
  'desktop-offline': 'connection.offline',
  unauthorized: 'connection.unauthorized',
  disconnected: 'connection.disconnected',
};

export function App() {
  const { t } = useExtensionI18n();
  const [state, setState] = useState<ExtensionState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  /** Desktop session request waiting for the user's permission gesture. */
  const [pendingSession, setPendingSession] = useState<SocialCaptureSessionRequest | null>(null);
  const [sessionPhase, setSessionPhase] = useState<
    'idle' | 'requesting' | 'granted' | 'denied' | 'error'
  >('idle');
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [platformBusy, setPlatformBusy] = useState<PlatformId | null>(null);
  const sessionStarting = sessionPhase === 'requesting' || sessionPhase === 'granted';

  useEffect(() => {
    let cancelled = false;

    void sendInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'state.request' }).then(
      (response) => {
        if (cancelled) {
          return;
        }
        if (response.ok) {
          setState(response.state);
        } else {
          setError(describeUiError(response.error));
        }
      },
    );

    // A desktop session request only becomes actionable here: this popup
    // owns the user gesture that grants the platform host.
    void sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'social.session.pending',
    }).then((response) => {
      if (cancelled) {
        return;
      }
      if (response.ok) {
        setPendingSession(response.pending ?? null);
      }
    });

    const unsubscribe = onStateChanged((next) => {
      setState(next);
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  async function runTaskAction(
    action: 'task.pause' | 'task.resume' | 'task.cancel',
    taskId: string,
  ): Promise<void> {
    const response = await sendInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action, taskId });
    setNotice(null);
    if (response.ok) {
      setState(response.state);
      setError(null);
    } else {
      setError(describeUiError(response.error));
    }
  }

  async function retrySessionSync(sessionId: string): Promise<void> {
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'session.retry-sync',
      sessionId,
    });
    if (response.ok) {
      setState(response.state);
      setError(null);
      setNotice(t('popup.retrySyncDone'));
    } else {
      setError(t('popup.retrySyncFailed') + describeUiError(response.error));
      setNotice(null);
    }
  }

  async function startPendingSession(): Promise<void> {
    const pending = pendingSession;
    if (pending === null || sessionStarting) {
      return;
    }

    // The click is the user gesture Chrome requires for `permissions.request`.
    // Nothing else in the popup starts a session.
    setSessionPhase('requesting');
    setSessionError(null);
    setNotice(null);
    const granted = await ensureSocialHostPermission(pending.platform);
    if (!granted) {
      setSessionPhase('denied');
      return;
    }

    setSessionPhase('granted');
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'social.session.start',
      requestId: pending.requestId,
    });
    if (response.ok) {
      setState(response.state);
      setPendingSession(null);
      setSessionPhase('idle');
      setNotice(t('popup.sessionRequestStarted'));
      return;
    }
    setSessionPhase('error');
    setSessionError(describeResponseError(response) ?? response.error);
  }

  /**
   * Enables/disables one platform. A social host permission must be requested
   * first and directly from this click: the gesture is consumed by the first
   * await, so no state write or other message may precede it.
   */
  async function setPlatformEnabled(entry: PlatformCatalogEntry, enabled: boolean): Promise<void> {
    setPlatformBusy(entry.id);
    setError(null);
    setNotice(null);
    if (enabled && entry.kind === 'social') {
      const granted = await ensureSocialHostPermission(entry.id);
      if (!granted) {
        setPlatformBusy(null);
        setError(t('popup.platformPermissionDenied', { platform: entry.displayName }));
        return;
      }
    }

    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'platform.status.setEnabled',
      platform: entry.id,
      enabled,
    });
    setPlatformBusy(null);
    if (response.ok) {
      setState(response.state);
      setNotice(
        t(enabled ? 'popup.platformEnabledNotice' : 'popup.platformDisabledNotice', {
          platform: entry.displayName,
        }),
      );
      return;
    }
    setError(describeResponseError(response) ?? response.error);
  }

  async function openPlatformLogin(entry: PlatformCatalogEntry): Promise<void> {
    setPlatformBusy(entry.id);
    setError(null);
    setNotice(null);
    let tabId: number | undefined;
    try {
      const tab = await browser.tabs.create({ url: entry.loginUrl });
      tabId = typeof tab?.id === 'number' ? tab.id : undefined;
    } catch (openError) {
      setPlatformBusy(null);
      setError(
        t('popup.platformLoginOpenFailed') +
          (openError instanceof Error ? openError.message : String(openError)),
      );
      return;
    }

    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'platform.status.loginOpened',
      platform: entry.id,
      ...(tabId === undefined ? {} : { tabId }),
    });
    setPlatformBusy(null);
    if (response.ok) {
      setState(response.state);
      setNotice(
        t(
          entry.statusCheck === false
            ? 'popup.platformLoginOpenedUnsupported'
            : 'popup.platformLoginOpened',
          { platform: entry.displayName },
        ),
      );
      return;
    }
    setError(describeResponseError(response) ?? response.error);
  }

  async function checkPlatform(entry: PlatformCatalogEntry): Promise<void> {
    setPlatformBusy(entry.id);
    setError(null);
    setNotice(null);
    try {
      let existing: { id?: number | undefined; windowId: number } | undefined;
      for (const pattern of entry.hostPatterns ?? [entry.hostPattern]) {
        const tabs = await browser.tabs.query({ url: pattern });
        existing = tabs.find((tab) => tab.id !== undefined);
        if (existing !== undefined) {
          break;
        }
      }
      if (existing?.id !== undefined) {
        await browser.tabs.update(existing.id, { active: true });
        await browser.windows.update(existing.windowId, { focused: true });
        try {
          await browser.tabs.sendMessage(existing.id, {
            type: PLATFORM_STATUS_CHECK_MESSAGE,
          });
          setNotice(t('popup.platformCheckRequested', { platform: entry.displayName }));
        } catch {
          // A stale tab from before an extension reload has no content script;
          // reloading it is enough to produce a fresh report.
          setNotice(t('popup.platformCheckNeedsReload', { platform: entry.displayName }));
        }
        return;
      }
      await browser.tabs.create({ url: entry.homeUrl });
      setNotice(t('popup.platformCheckOpened', { platform: entry.displayName }));
    } catch (checkError) {
      setError(
        t('popup.platformCheckFailed') +
          (checkError instanceof Error ? checkError.message : String(checkError)),
      );
    } finally {
      setPlatformBusy(null);
    }
  }

  async function reconnect(): Promise<void> {
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.reconnect',
    });
    if (response.ok) {
      setState(response.state);
      setError(null);
      setNotice(reconnectHint(response.state.connection, t));
    } else {
      setError(describeUiError(response.error));
      setNotice(null);
    }
  }

  async function launchDesktop(): Promise<void> {
    setLaunching(true);
    setError(null);
    setNotice(t('guidance.starting'));
    try {
      // Handing the custom scheme to the OS is what actually starts the app.
      await browser.tabs.create({ url: DESKTOP_LAUNCH_URL });
    } catch {
      // Chrome may reject the tab synchronously; the background retries it.
    }
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'desktop.launch',
    });
    setLaunching(false);
    if (response.ok) {
      setState(response.state);
      setNotice(t('guidance.launched'));
    } else {
      setError(describeResponseError(response));
      setNotice(null);
    }
  }

  async function openDesktop(): Promise<void> {
    const connection = state?.connection;
    if (connection === 'connected') {
      const response = await sendInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'desktop.open',
      });
      setError(describeResponseError(response));
      setNotice(null);
      return;
    }

    if (connection === 'pairing') {
      setError(null);
      setNotice(t('guidance.pairing'));
      return;
    }

    if (connection === 'connecting') {
      setError(null);
      setNotice(t('guidance.connecting'));
      return;
    }

    if (connection === 'unauthorized' || connection === 'disconnected') {
      await reconnect();
      return;
    }

    // Offline (or not loaded yet): start the app through the custom scheme.
    await launchDesktop();
  }

  async function openSettings(hash?: string): Promise<void> {
    if (hash === undefined) {
      await browser.runtime.openOptionsPage();
      return;
    }
    if (hash === '#schedules') {
      const url = browser.runtime.getURL('/options.html#schedules');
      // Reuse an already open options page instead of piling up tabs.
      const existing = await browser.tabs.query({
        url: browser.runtime.getURL('/options.html*'),
      });
      const tab = existing[0];
      if (tab?.id !== undefined) {
        await browser.tabs.update(tab.id, { active: true });
        await browser.windows.update(tab.windowId, { focused: true });
        return;
      }
      await browser.tabs.create({ url });
      return;
    }
    await browser.tabs.create({ url: browser.runtime.getURL('/options.html') });
  }

  const state_ = state;
  const platformStatuses = state_?.platformStatuses ?? defaultPlatformStatusTable();
  const activeTask = state_?.activeTask ?? null;
  const activeSession = state_?.activeSession ?? null;
  const dueReminderCount = state_?.dueReminderCount ?? 0;
  const history = state_?.tasks.filter((task) => task.kind !== 'quick') ?? [];
  const offline =
    state_ !== null &&
    (state_.connection === 'desktop-offline' || state_.connection === 'disconnected');

  return (
    <div className="w-[360px] bg-background p-4 text-foreground">
      <header className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h1 className="text-sm font-semibold">{t('popup.title')}</h1>
          <p className="text-xs text-muted-foreground">{t('popup.subtitle')}</p>
        </div>
        {state_ === null ? (
          <Badge variant="secondary">{t('connection.connecting')}</Badge>
        ) : (
          <ConnectionBadge state={state_} />
        )}
      </header>

      {state_ === null ? (
        <Card size="sm">
          <CardContent className="py-4 text-sm text-muted-foreground">
            {t('popup.waiting')}
          </CardContent>
        </Card>
      ) : (
        <Tabs defaultValue="task">
          <TabsList className="w-full">
            <TabsTrigger value="task">{t('popup.tabTask')}</TabsTrigger>
            <TabsTrigger value="history">{t('popup.tabHistory')}</TabsTrigger>
            <TabsTrigger value="platforms">{t('popup.tabPlatforms')}</TabsTrigger>
          </TabsList>

          <TabsContent value="task" className="mt-3 space-y-3">
            {dueReminderCount > 0 ? (
              <Card size="sm">
                <CardHeader>
                  <CardTitle>{t('popup.remindersTitle')}</CardTitle>
                  <CardDescription>
                    {t('popup.remindersDescription', { count: dueReminderCount })}
                  </CardDescription>
                </CardHeader>
                <CardFooter>
                  <Button size="sm" onClick={() => void openSettings('#schedules')}>
                    {t('popup.openReminders')}
                  </Button>
                </CardFooter>
              </Card>
            ) : null}

            {pendingSession === null ? null : (
              <Card size="sm" data-testid="popup-session-request">
                <CardHeader>
                  <CardTitle>{t('popup.sessionRequestTitle')}</CardTitle>
                  <CardDescription>
                    {t('popup.sessionRequestPlatform', { platform: pendingSession.platform })}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-1 text-xs text-muted-foreground">
                  <p className="truncate">
                    {t('popup.sessionRequestQuery', { query: pendingSession.query })}
                  </p>
                  <p className="truncate">
                    {t('popup.sessionRequestSubject', {
                      type: pendingSession.subject.type,
                      id: pendingSession.subject.id,
                    })}
                  </p>
                  <p>{t('popup.sessionRequestKeepOpen')}</p>
                  {sessionPhase === 'granted' ? (
                    <p role="status">{t('popup.sessionRequestGranted')}</p>
                  ) : null}
                  {sessionPhase === 'denied' ? (
                    <p className="text-destructive" role="alert">
                      {t('popup.sessionRequestDenied')}
                    </p>
                  ) : null}
                  {sessionPhase === 'error' ? (
                    <p className="text-destructive" role="alert">
                      {t('popup.sessionRequestError')}
                      {sessionError ?? ''}
                    </p>
                  ) : null}
                </CardContent>
                <CardFooter>
                  <Button
                    className="w-full"
                    size="sm"
                    disabled={sessionStarting}
                    onClick={() => void startPendingSession()}
                  >
                    {sessionStarting
                      ? t('popup.sessionRequestStarting')
                      : t('popup.sessionRequestStart')}
                  </Button>
                </CardFooter>
              </Card>
            )}

            {activeSession === null ? null : (
              <Card size="sm" data-testid="popup-active-session">
                <CardHeader>
                  <CardTitle className="flex items-center justify-between gap-2">
                    <span className="truncate">{t('popup.sessionActiveTitle')}</span>
                    <Badge variant="secondary">
                      {t('popup.records', { count: activeSession.recordsCollected })}
                    </Badge>
                  </CardTitle>
                  <CardDescription>{t('popup.sessionActiveDescription')}</CardDescription>
                </CardHeader>
              </Card>
            )}

            {activeTask === null && activeSession === null ? (
              <Card size="sm">
                <CardHeader>
                  <CardTitle>{t('popup.emptyTitle')}</CardTitle>
                  <CardDescription>
                    {offline ? t('popup.emptyOffline') : t('popup.emptyDescription')}
                  </CardDescription>
                </CardHeader>
              </Card>
            ) : activeTask === null ? null : (
              <TaskCard task={activeTask} onAction={runTaskAction} />
            )}

            {state_.lastErrorCode === null ? null : (
              <p className="rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive">
                {t('popup.lastError')}
                <code className="font-mono">{state_.lastErrorCode}</code>
              </p>
            )}

            <Card size="sm">
              <CardContent className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{t('popup.results')}</span>
                <span className="text-lg font-semibold tabular-nums">{state_.resultCount}</span>
              </CardContent>
            </Card>

            {state_.unsyncedQuickCount > 0 ? (
              <p className="text-xs text-muted-foreground">
                {t('popup.unsyncedQuick', { count: state_.unsyncedQuickCount })}
              </p>
            ) : null}

            {state_.quickAddLastError === null ? null : (
              <p
                className="rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive"
                title={state_.quickAddLastError.message}
              >
                {t('popup.quickAddLastError', {
                  message: state_.quickAddLastError.message,
                })}
              </p>
            )}

            <Button
              className="w-full"
              variant="outline"
              disabled={launching}
              onClick={() => void openDesktop()}
            >
              {t(state_.connection === 'connected' ? 'popup.ctaFocus' : 'popup.ctaConnect')}
            </Button>
          </TabsContent>

          <TabsContent value="history" className="mt-3 space-y-2">
            {history.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t('popup.historyEmpty')}
              </p>
            ) : (
              history.slice(0, 5).map((task) => (
                <Card key={task.taskId} size="sm">
                  <CardContent className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{task.name ?? task.taskId}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {task.platform ?? t('popup.unknownPlatform')} ·{' '}
                        {t('popup.records', { count: task.recordsCollected })}
                      </p>
                    </div>
                    <Badge variant={task.status === 'failed' ? 'destructive' : 'secondary'}>
                      {t(STATUS_LABEL_KEY[task.status])}
                    </Badge>
                  </CardContent>
                  {task.kind === 'session' && task.syncPaused === true ? (
                    <CardFooter>
                      <Button
                        size="xs"
                        variant="outline"
                        data-testid="session-retry-sync"
                        onClick={() => void retrySessionSync(task.taskId)}
                      >
                        {t('popup.retrySync')}
                      </Button>
                    </CardFooter>
                  ) : null}
                </Card>
              ))
            )}
          </TabsContent>

          <TabsContent value="platforms" className="mt-3 space-y-2" data-testid="popup-platforms">
            <div className="space-y-1">
              <h2 className="text-sm font-semibold">{t('popup.platformsTitle')}</h2>
              <p className="text-xs text-muted-foreground">{t('popup.platformsDescription')}</p>
            </div>
            {PLATFORM_CATALOG.map((entry) => (
              <PlatformRow
                key={entry.id}
                entry={entry}
                status={platformStatuses[entry.id]}
                busy={platformBusy === entry.id}
                onToggle={(enabled) => void setPlatformEnabled(entry, enabled)}
                onOpenLogin={() => void openPlatformLogin(entry)}
                onCheck={() => void checkPlatform(entry)}
              />
            ))}
          </TabsContent>
        </Tabs>
      )}

      <Button className="mt-2 w-full" size="sm" variant="ghost" onClick={() => void openSettings()}>
        {t('popup.settings')}
      </Button>

      {notice === null ? null : (
        <p
          className="mt-3 rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground"
          role="status"
        >
          {notice}
        </p>
      )}

      {error === null ? null : (
        <p
          className="mt-3 rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive"
          role="alert"
        >
          {error}
        </p>
      )}
    </div>
  );
}

function reconnectHint(connection: ExtensionState['connection'], t: Translate): string {
  switch (connection) {
    case 'connected':
      return t('guidance.reconnect.connected');
    case 'pairing':
      return t('guidance.reconnect.pairing');
    case 'connecting':
      return t('guidance.reconnect.connecting');
    case 'unauthorized':
      return t('guidance.reconnect.unauthorized');
    case 'desktop-offline':
      return t('guidance.reconnect.offline');
    case 'disconnected':
      return t('guidance.reconnect.disconnected');
  }
}

function ConnectionBadge({ state }: { state: ExtensionState }) {
  const { t } = useExtensionI18n();
  const label = t(CONNECTION_LABEL_KEY[state.connection]);
  if (state.connection === 'connected') {
    return <Badge>{label}</Badge>;
  }
  const destructive = state.connection === 'desktop-offline' || state.connection === 'unauthorized';
  return <Badge variant={destructive ? 'destructive' : 'secondary'}>{label}</Badge>;
}

interface PlatformRowProps {
  entry: PlatformCatalogEntry;
  status: PlatformStatus;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onOpenLogin: () => void;
  onCheck: () => void;
}

function PlatformRow({ entry, status, busy, onToggle, onOpenLogin, onCheck }: PlatformRowProps) {
  const { t, locale } = useExtensionI18n();
  const waiting = isAwaitingLogin(status);
  const loginKey =
    status.login === 'logged_in'
      ? 'popup.platformLogin.loggedIn'
      : waiting
        ? 'popup.platformLogin.waiting'
        : status.login === 'logged_out'
          ? 'popup.platformLogin.loggedOut'
          : 'popup.platformLogin.unknown';
  const dotClass =
    status.login === 'logged_in'
      ? 'bg-emerald-500'
      : waiting
        ? 'bg-sky-500'
        : status.login === 'logged_out'
          ? 'bg-amber-500'
          : 'bg-muted-foreground/40';
  const unavailable = entry.availability === 'unavailable';
  const checkSupported = entry.statusCheck !== false;
  const checkedLabel = !checkSupported
    ? t('popup.platformCheckUnsupported')
    : status.checkedAt === undefined
      ? t('popup.platformNotChecked')
      : t('popup.platformCheckedAt', {
          time: new Date(status.checkedAt).toLocaleString(locale, {
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          }),
        });

  return (
    <Card size="sm" data-testid={`platform-row-${entry.id}`}>
      <CardContent className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${dotClass}`}
              data-testid={`platform-dot-${entry.id}`}
            />
            <span className="truncate text-sm font-medium">{entry.displayName}</span>
            {unavailable ? (
              <Badge variant="secondary">{t('popup.platformUnavailableShort')}</Badge>
            ) : null}
          </div>
          <span className="shrink-0 text-xs text-muted-foreground">{t(loginKey)}</span>
        </div>
        <p className="text-xs text-muted-foreground">
          {status.enabled ? t('popup.platformEnabled') : t('popup.platformDisabled')}
          {' · '}
          {checkedLabel}
          {unavailable ? ` · ${t('popup.platformUnavailableReason')}` : null}
        </p>
        <div className="flex flex-wrap gap-1">
          <Button
            size="xs"
            variant={status.enabled ? 'secondary' : 'default'}
            aria-pressed={status.enabled}
            disabled={busy || unavailable}
            onClick={() => onToggle(!status.enabled)}
          >
            {status.enabled ? t('popup.platformDisableAction') : t('popup.platformEnableAction')}
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={onOpenLogin}>
            {t('popup.platformOpenLogin')}
          </Button>
          <Button size="xs" variant="ghost" disabled={busy || !checkSupported} onClick={onCheck}>
            {t('popup.platformCheck')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

interface TaskCardProps {
  task: TaskRecord;
  onAction: (action: 'task.pause' | 'task.resume' | 'task.cancel', taskId: string) => void;
}

function TaskCard({ task, onAction }: TaskCardProps) {
  const { t } = useExtensionI18n();
  const progress =
    task.maxItems === undefined
      ? null
      : Math.min(100, Math.round((task.recordsCollected / task.maxItems) * 100));

  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle className="flex items-center justify-between gap-2">
          <span className="truncate">{task.name ?? task.taskId}</span>
          <Badge variant="secondary">{t(STATUS_LABEL_KEY[task.status])}</Badge>
        </CardTitle>
        <CardDescription>
          {task.platform ?? t('popup.unknownPlatform')}
          {task.scheduleId === undefined ? null : ` · ${t('popup.scheduled')}`}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        <Progress value={progress} />
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>{t('popup.records', { count: task.recordsCollected })}</span>
          <span>{progress === null ? t('popup.progressCollecting') : `${progress}%`}</span>
        </div>
      </CardContent>
      <CardFooter className="gap-2">
        {task.status === 'paused' ? (
          <Button size="sm" onClick={() => onAction('task.resume', task.taskId)}>
            {t('popup.actionResume')}
          </Button>
        ) : (
          <Button
            size="sm"
            variant="secondary"
            disabled={task.status !== 'running' && task.status !== 'accepted'}
            onClick={() => onAction('task.pause', task.taskId)}
          >
            {t('popup.actionPause')}
          </Button>
        )}
        <Button
          size="sm"
          variant="destructive"
          disabled={task.status === 'completed' || task.status === 'cancelled'}
          onClick={() => onAction('task.cancel', task.taskId)}
        >
          {t('popup.actionCancel')}
        </Button>
      </CardFooter>
    </Card>
  );
}
