import { buildSearchUrl, DESKTOP_LAUNCH_URL } from '@product-scout/contracts';
import { useEffect, useState, type ReactNode } from 'react';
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
import { Input } from '@product-scout/ui/components/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@product-scout/ui/components/tabs';

import { adapterRegistry } from '../../src/runtime/page/registry.ts';
import { describeConnectionError, describeResponseError, describeUiError } from '../../src/errors';
import { hasMessage, useExtensionI18n, type Translate } from '../../src/i18n';
import { useThemePreference } from '../../src/theme';
import { SCHEDULE_PLATFORM_OPTIONS } from './platform-options';
import {
  INTERNAL_MESSAGE_TYPE,
  onStateChanged,
  sendInternalRequest,
  type ExtensionState,
} from '../../messaging/internal';
import type {
  CollectionSchedule,
  ScheduleCadence,
  ScheduleStatus,
} from '../../src/runtime/schedules/schedule.ts';

const CONNECTION_LABEL_KEY: Record<ExtensionState['connection'], string> = {
  connected: 'connection.connected',
  connecting: 'connection.connecting',
  pairing: 'connection.pairing',
  'desktop-offline': 'connection.offline',
  unauthorized: 'connection.unauthorized',
  disconnected: 'connection.disconnected',
};

const HINT_KEY: Record<ExtensionState['connection'], string | null> = {
  connected: null,
  connecting: 'options.hintConnecting',
  pairing: 'options.hintPairing',
  'desktop-offline': 'options.hintOffline',
  unauthorized: 'options.hintUnauthorized',
  disconnected: 'options.hintDisconnected',
};

const STATUS_KEY: Record<ScheduleStatus, string> = {
  running: 'scheduleStatus.running',
  reminded: 'scheduleStatus.reminded',
  completed: 'scheduleStatus.completed',
  failed: 'scheduleStatus.failed',
  skipped: 'scheduleStatus.skipped',
};

type Platform = CollectionSchedule['platform'];
type Action = CollectionSchedule['action'];
type Mode = CollectionSchedule['mode'];
type ExpectedAuthState = NonNullable<CollectionSchedule['expectedAuthState']>;

interface ScheduleDraft {
  id?: string;
  enabled: boolean;
  name: string;
  platform: Platform;
  action: Action;
  query: string;
  url: string;
  mode: Mode;
  cadenceType: ScheduleCadence['type'];
  time: string;
  weekdays: number[];
  intervalMinutes: string;
  jitterMinutes: string;
  maxItems: string;
  maxPages: string;
  expectedAuthState: '' | ExpectedAuthState;
  autoConfirmedAt?: string;
  riskAccepted: boolean;
}

const EMPTY_DRAFT: ScheduleDraft = {
  enabled: true,
  name: '',
  platform: 'etsy',
  action: 'search',
  query: '',
  url: '',
  mode: 'remind',
  cadenceType: 'daily',
  time: '09:00',
  weekdays: [1],
  intervalMinutes: '1440',
  jitterMinutes: '0',
  maxItems: '',
  maxPages: '',
  expectedAuthState: '',
  riskAccepted: false,
};

function draftFromSchedule(schedule: CollectionSchedule): ScheduleDraft {
  return {
    id: schedule.id,
    enabled: schedule.enabled,
    name: schedule.name,
    platform: schedule.platform,
    action: schedule.action,
    query: schedule.query ?? '',
    url: schedule.url,
    mode: schedule.mode,
    cadenceType: schedule.cadence.type,
    time: schedule.cadence.type === 'interval' ? '09:00' : schedule.cadence.time,
    weekdays: schedule.cadence.type === 'weekly' ? schedule.cadence.weekdays : [1],
    intervalMinutes:
      schedule.cadence.type === 'interval' ? String(schedule.cadence.minutes) : '1440',
    jitterMinutes: String(schedule.jitterMinutes),
    maxItems: schedule.maxItems === undefined ? '' : String(schedule.maxItems),
    maxPages: schedule.maxPages === undefined ? '' : String(schedule.maxPages),
    expectedAuthState: schedule.expectedAuthState ?? '',
    ...(schedule.autoConfirmedAt === undefined
      ? {}
      : { autoConfirmedAt: schedule.autoConfirmedAt }),
    riskAccepted: schedule.mode === 'auto' && schedule.autoConfirmedAt !== undefined,
  };
}

function numberOrUndefined(value: string): number | undefined {
  if (value.trim() === '') {
    return undefined;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function cadenceFromDraft(draft: ScheduleDraft): ScheduleCadence {
  if (draft.cadenceType === 'interval') {
    return { type: 'interval', minutes: Number(draft.intervalMinutes) };
  }
  if (draft.cadenceType === 'weekly') {
    return { type: 'weekly', weekdays: draft.weekdays, time: draft.time };
  }
  return { type: 'daily', time: draft.time };
}

export function App() {
  const {
    t,
    locale,
    preference: localePreference,
    setPreference: setLocalePreference,
  } = useExtensionI18n();
  const { preference: themePreference, setPreference: setThemePreference } = useThemePreference();
  const [state, setState] = useState<ExtensionState | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState(() =>
    globalThis.location?.hash === '#schedules' ? 'schedules' : 'connection',
  );
  const [draft, setDraft] = useState<ScheduleDraft>(EMPTY_DRAFT);
  const dueReminderCount = state?.dueReminderCount ?? 0;

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = onStateChanged((next) => {
      setState(next);
    });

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

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (tab !== 'schedules' || dueReminderCount <= 0) {
      return;
    }
    void sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'schedule.acknowledge',
    }).then((response) => {
      if (response.ok) {
        setState(response.state);
      }
    });
  }, [tab, dueReminderCount]);

  async function reconnect(): Promise<void> {
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.reconnect',
    });
    if (response.ok) {
      setState(response.state);
      setNotice(t('options.reconnectRequested'));
      setError(null);
    } else {
      setError(describeUiError(response.error));
      setNotice(null);
    }
  }

  /** Starts the app when the repair handshake finds nothing listening. */
  async function launchDesktop(): Promise<void> {
    setError(null);
    setNotice(t('guidance.starting'));
    try {
      await browser.tabs.create({ url: DESKTOP_LAUNCH_URL });
    } catch {
      // Handing the scheme to the OS may fail here; the background retries.
    }
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'desktop.launch',
    });
    if (!response.ok) {
      setError(describeResponseError(response));
      setNotice(null);
      return;
    }
    setState(response.state);
    setNotice(
      response.state.connection === 'pairing'
        ? t('guidance.reauthorize.pairing')
        : t('guidance.launched'),
    );
  }

  /**
   * One click runs one repair handshake. The desktop still asks the user to
   * approve; nothing here retries on its own.
   */
  async function reauthorize(): Promise<void> {
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'channel.repair',
    });
    if (!response.ok) {
      setError(describeUiError(response.error));
      setNotice(null);
      return;
    }

    setState(response.state);
    setError(null);
    const connection = response.state.connection;
    if (connection === 'desktop-offline' || connection === 'disconnected') {
      await launchDesktop();
      return;
    }
    setNotice(
      connection === 'pairing'
        ? t('guidance.reauthorize.pairing')
        : connection === 'unauthorized'
          ? t('options.hintUnauthorized')
          : t('options.reauthorizeRequested'),
    );
  }

  async function scheduleAction(
    action: 'schedule.remove' | 'schedule.run',
    scheduleId: string,
  ): Promise<void> {
    const response = await sendInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action, scheduleId });
    if (response.ok) {
      setState(response.state);
      setNotice(t('options.scheduleActionDone'));
      setError(null);
    } else {
      setError(describeUiError(response.error));
      setNotice(null);
    }
  }

  async function toggleSchedule(schedule: CollectionSchedule): Promise<void> {
    // Saving the whole schedule keeps the single-auto-per-platform rule and
    // next-run calculation in one place. The service recomputes a stale
    // nextRunAt; do not send the old one as a hint.
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'schedule.save',
      // Never send the old timestamp as a hint; the service derives it again.
      schedule: { ...schedule, enabled: !schedule.enabled, nextRunAt: undefined },
    });
    if (response.ok) {
      setState(response.state);
      setNotice(t('options.scheduleSaved'));
      setError(null);
    } else {
      setError(describeUiError(response.error));
      setNotice(null);
    }
  }

  async function saveDraft(): Promise<void> {
    setError(null);
    setNotice(null);
    if (draft.name.trim() === '') {
      setError(t('options.scheduleNameRequired'));
      return;
    }
    if (draft.mode === 'auto' && !draft.riskAccepted) {
      setError(t('options.scheduleRiskRequired'));
      return;
    }
    const explicitUrl = draft.url.trim();
    if (explicitUrl === '' && draft.action !== 'search') {
      setError(t('options.scheduleUrlRequired'));
      return;
    }
    const url = explicitUrl === '' ? buildSearchUrl(draft.platform, draft.query) : explicitUrl;
    const now = new Date().toISOString();
    const cadence = cadenceFromDraft(draft);
    const schedule = {
      ...(draft.id === undefined ? {} : { id: draft.id }),
      name: draft.name.trim(),
      platform: draft.platform,
      action: draft.action,
      // `null` explicitly clears optional fields; the service removes them
      // instead of merging the old value back.
      query: draft.query.trim() === '' ? null : draft.query.trim(),
      url,
      mode: draft.mode,
      sync: 'local',
      cadence,
      jitterMinutes: numberOrUndefined(draft.jitterMinutes) ?? 0,
      // New plans are enabled; an edit keeps the plan's current state.
      enabled: draft.id === undefined ? true : draft.enabled,
      createdAt: now,
      updatedAt: now,
      ...(draft.mode === 'auto' ? { autoConfirmedAt: draft.autoConfirmedAt ?? now } : {}),
      maxItems: numberOrUndefined(draft.maxItems) ?? null,
      maxPages: numberOrUndefined(draft.maxPages) ?? null,
      expectedAuthState: draft.expectedAuthState === '' ? null : draft.expectedAuthState,
    };
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'schedule.save',
      schedule,
    });
    if (response.ok) {
      setState(response.state);
      setDraft(EMPTY_DRAFT);
      setNotice(t('options.scheduleSaved'));
    } else {
      setError(describeUiError(response.error));
    }
  }

  async function clearPacing(platform: string): Promise<void> {
    const response = await sendInternalRequest({
      type: INTERNAL_MESSAGE_TYPE,
      action: 'pacing.clear',
      platform,
    });
    if (response.ok) {
      setState(response.state);
      setNotice(t('options.pacingCleared'));
      setError(null);
    } else {
      setError(describeUiError(response.error));
      setNotice(null);
    }
  }

  const hintKey = state === null ? null : HINT_KEY[state.connection];
  // The offline hint already explains the causes; a raw fetch error would only
  // repeat it with less useful wording.
  const connectionError =
    state === null || state.connection === 'desktop-offline'
      ? null
      : describeConnectionError(state.connectionError);

  return (
    <main className="mx-auto max-w-2xl bg-background p-6 text-foreground">
      <header className="mb-4">
        <h1 className="text-xl font-semibold">{t('options.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('options.subtitle')}</p>
      </header>

      <div className="mb-6 flex flex-wrap items-center gap-x-6 gap-y-2">
        <Segmented
          label={t('options.appearance')}
          value={themePreference}
          options={[
            { value: 'system', label: t('options.themeSystem') },
            { value: 'light', label: t('options.themeLight') },
            { value: 'dark', label: t('options.themeDark') },
          ]}
          onChange={setThemePreference}
        />
        <Segmented
          label={t('options.language')}
          value={localePreference}
          options={[
            { value: 'system', label: t('options.localeSystem') },
            { value: 'zh-CN', label: t('options.localeZh') },
            { value: 'en', label: t('options.localeEn') },
          ]}
          onChange={setLocalePreference}
        />
      </div>

      <Tabs value={tab} onValueChange={(value) => setTab(String(value))}>
        <TabsList>
          <TabsTrigger value="connection">{t('options.tabConnection')}</TabsTrigger>
          <TabsTrigger value="collection">{t('options.tabCollection')}</TabsTrigger>
          <TabsTrigger value="schedules">{t('options.tabSchedules')}</TabsTrigger>
          <TabsTrigger value="about">{t('options.tabAbout')}</TabsTrigger>
        </TabsList>

        <TabsContent value="connection" className="mt-4 space-y-4">
          <Card size="sm">
            <CardHeader>
              <CardTitle className="flex items-center justify-between gap-2">
                <span>{t('options.desktop')}</span>
                {state === null ? (
                  <Badge variant="secondary">{t('connection.connecting')}</Badge>
                ) : (
                  <StatusBadge state={state} />
                )}
              </CardTitle>
              <CardDescription>{t('options.description')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <p className="text-xs text-muted-foreground">{t('options.autoPair')}</p>
              {hintKey === null ? null : (
                <p className="text-xs text-muted-foreground">{t(hintKey)}</p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    void (state?.connection === 'unauthorized' ? reauthorize() : reconnect())
                  }
                >
                  {t(
                    state?.connection === 'unauthorized'
                      ? 'options.reauthorize'
                      : 'options.reconnect',
                  )}
                </Button>
              </div>
              {connectionError === null ? null : (
                <p className="text-xs text-destructive">{connectionError}</p>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="collection" className="mt-4 space-y-4">
          <Card size="sm">
            <CardHeader>
              <CardTitle>{t('options.platformsTitle')}</CardTitle>
              <CardDescription>{t('options.platformsDescription')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {adapterRegistry.list().map((adapter) => (
                <div
                  key={adapter.platform}
                  className="flex items-center justify-between rounded-lg border border-border px-3 py-2"
                >
                  <span className="text-sm font-medium capitalize">{adapter.platform}</span>
                  <Badge variant="secondary">{t('options.platformSupported')}</Badge>
                </div>
              ))}
              <p className="pt-2 text-xs text-muted-foreground">{t('options.platformsNote')}</p>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="schedules" className="mt-4 space-y-4">
          <ScheduleList
            state={state}
            locale={locale}
            t={t}
            onEdit={(schedule) => setDraft(draftFromSchedule(schedule))}
            onRun={(id) => void scheduleAction('schedule.run', id)}
            onDelete={(id) => void scheduleAction('schedule.remove', id)}
            onToggle={(schedule) => void toggleSchedule(schedule)}
          />

          <Card size="sm">
            <CardHeader>
              <CardTitle>{t('options.scheduleFormTitle')}</CardTitle>
              <CardDescription>{t('options.scheduleFormDescription')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Field label={t('options.scheduleName')}>
                <Input
                  value={draft.name}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, name: event.target.value }))
                  }
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('options.schedulePlatform')}>
                  <NativeSelect
                    value={draft.platform}
                    onChange={(value) =>
                      setDraft((current) => ({ ...current, platform: value as Platform }))
                    }
                    options={[...SCHEDULE_PLATFORM_OPTIONS]}
                  />
                </Field>
                <Field label={t('options.scheduleAction')}>
                  <NativeSelect
                    value={draft.action}
                    onChange={(value) =>
                      setDraft((current) => ({ ...current, action: value as Action }))
                    }
                    options={[
                      { value: 'search', label: t('options.actionSearch') },
                      { value: 'listing_detail', label: t('options.actionListing') },
                      { value: 'seller_detail', label: t('options.actionSeller') },
                      { value: 'reviews', label: t('options.actionReviews') },
                    ]}
                  />
                </Field>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('options.scheduleQuery')}>
                  <Input
                    value={draft.query}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, query: event.target.value }))
                    }
                  />
                </Field>
                <Field label={t('options.scheduleMode')}>
                  <NativeSelect
                    value={draft.mode}
                    onChange={(value) =>
                      setDraft((current) => ({ ...current, mode: value as Mode }))
                    }
                    options={[
                      { value: 'remind', label: t('options.modeRemind') },
                      { value: 'auto', label: t('options.modeAuto') },
                    ]}
                  />
                </Field>
              </div>
              <Field label={t('options.scheduleUrl')}>
                <Input
                  value={draft.url}
                  placeholder={buildSearchUrl(draft.platform, draft.query)}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, url: event.target.value }))
                  }
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('options.scheduleCadence')}>
                  <NativeSelect
                    value={draft.cadenceType}
                    onChange={(value) =>
                      setDraft((current) => ({
                        ...current,
                        cadenceType: value as ScheduleCadence['type'],
                      }))
                    }
                    options={[
                      { value: 'daily', label: t('options.cadenceDaily') },
                      { value: 'weekly', label: t('options.cadenceWeekly') },
                      { value: 'interval', label: t('options.cadenceInterval') },
                    ]}
                  />
                </Field>
                {draft.cadenceType === 'interval' ? (
                  <Field label={t('options.scheduleIntervalMinutes')}>
                    <Input
                      type="number"
                      min={15}
                      value={draft.intervalMinutes}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          intervalMinutes: event.target.value,
                        }))
                      }
                    />
                  </Field>
                ) : (
                  <Field label={t('options.scheduleTime')}>
                    <Input
                      type="time"
                      value={draft.time}
                      onChange={(event) =>
                        setDraft((current) => ({ ...current, time: event.target.value }))
                      }
                    />
                  </Field>
                )}
              </div>
              {draft.cadenceType === 'weekly' ? (
                <Field label={t('options.scheduleWeekdays')}>
                  <div className="flex flex-wrap gap-2">
                    {[0, 1, 2, 3, 4, 5, 6].map((day) => (
                      <label key={day} className="flex items-center gap-1 text-xs">
                        <input
                          type="checkbox"
                          checked={draft.weekdays.includes(day)}
                          onChange={(event) =>
                            setDraft((current) => ({
                              ...current,
                              weekdays: event.target.checked
                                ? [...new Set([...current.weekdays, day])].sort(
                                    (left, right) => left - right,
                                  )
                                : current.weekdays.filter((value) => value !== day),
                            }))
                          }
                        />
                        {weekdayLabel(day, locale)}
                      </label>
                    ))}
                  </div>
                </Field>
              ) : null}
              <div className="grid grid-cols-3 gap-3">
                <Field label={t('options.scheduleJitter')}>
                  <Input
                    type="number"
                    min={0}
                    max={180}
                    value={draft.jitterMinutes}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, jitterMinutes: event.target.value }))
                    }
                  />
                </Field>
                <Field label={t('options.scheduleMaxItems')}>
                  <Input
                    type="number"
                    min={1}
                    value={draft.maxItems}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, maxItems: event.target.value }))
                    }
                  />
                </Field>
                <Field label={t('options.scheduleMaxPages')}>
                  <Input
                    type="number"
                    min={1}
                    value={draft.maxPages}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, maxPages: event.target.value }))
                    }
                  />
                </Field>
              </div>
              <Field label={t('options.scheduleExpectedAuth')}>
                <NativeSelect
                  value={draft.expectedAuthState}
                  onChange={(value) =>
                    setDraft((current) => ({
                      ...current,
                      expectedAuthState: value as '' | ExpectedAuthState,
                    }))
                  }
                  options={[
                    { value: '', label: t('options.authAny') },
                    { value: 'authenticated', label: t('options.authAuthenticated') },
                    { value: 'anonymous', label: t('options.authAnonymous') },
                    { value: 'unknown', label: t('options.authUnknown') },
                  ]}
                />
              </Field>

              <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs">
                <p className="font-medium">{t('options.scheduleRiskTitle')}</p>
                <p className="mt-1 text-muted-foreground">{t('options.scheduleRiskNotice')}</p>
                {draft.mode === 'auto' ? (
                  <label className="mt-2 flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={draft.riskAccepted}
                      onChange={(event) =>
                        setDraft((current) => ({
                          ...current,
                          riskAccepted: event.target.checked,
                        }))
                      }
                    />
                    <span>{t('options.scheduleRiskConfirm')}</span>
                  </label>
                ) : null}
                <p className="mt-2 text-muted-foreground">{t('options.scheduleSyncLocal')}</p>
                <label className="mt-1 flex items-center gap-2 text-muted-foreground">
                  <input type="checkbox" disabled />
                  <span>{t('options.scheduleSyncDesktop')}</span>
                </label>
              </div>
            </CardContent>
            <CardFooter className="gap-2">
              <Button size="sm" onClick={() => void saveDraft()}>
                {t('options.scheduleSave')}
              </Button>
              {draft.id === undefined ? null : (
                <Button size="sm" variant="ghost" onClick={() => setDraft(EMPTY_DRAFT)}>
                  {t('options.scheduleCancelEdit')}
                </Button>
              )}
            </CardFooter>
          </Card>

          <PacingStatus
            state={state}
            locale={locale}
            t={t}
            onClear={(platform) => void clearPacing(platform)}
          />
        </TabsContent>

        <TabsContent value="about" className="mt-4">
          <Card size="sm">
            <CardHeader>
              <CardTitle>{t('options.aboutTitle')}</CardTitle>
              <CardDescription>{t('options.aboutDescription')}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2 text-sm text-muted-foreground">
              <div className="flex items-center justify-between">
                <span>{t('options.version')}</span>
                <span className="font-mono">{browser.runtime.getManifest().version}</span>
              </div>
              <div className="flex items-center justify-between">
                <span>{t('options.manifest')}</span>
                <span className="font-mono">MV3</span>
              </div>
              <div className="flex items-center justify-between">
                <span>{t('options.transport')}</span>
                <span className="font-mono">{t('options.localWebSocket')}</span>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {notice === null ? null : (
        <p className="mt-4 text-xs text-muted-foreground" role="status">
          {notice}
        </p>
      )}
      {error === null ? null : (
        <p className="mt-4 rounded-md bg-destructive/10 px-2 py-1 text-xs text-destructive">
          {error}
        </p>
      )}
    </main>
  );
}

interface ScheduleListProps {
  state: ExtensionState | null;
  locale: string;
  t: Translate;
  onEdit: (schedule: CollectionSchedule) => void;
  onRun: (id: string) => void;
  onDelete: (id: string) => void;
  onToggle: (schedule: CollectionSchedule) => void;
}

function ScheduleList({ state, locale, t, onEdit, onRun, onDelete, onToggle }: ScheduleListProps) {
  const schedules = state?.schedules ?? [];
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('options.schedulesTitle')}</CardTitle>
        <CardDescription>{t('options.schedulesDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {schedules.length === 0 ? (
          <p className="py-3 text-center text-xs text-muted-foreground">
            {t('options.schedulesEmpty')}
          </p>
        ) : (
          schedules.map((schedule) => (
            <div key={schedule.id} className="space-y-2 rounded-lg border border-border px-3 py-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium">{schedule.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {schedule.platform} · {t(`options.mode.${schedule.mode}`)} ·{' '}
                    {formatCadence(schedule.cadence, t, locale)}
                  </p>
                </div>
                <Badge
                  variant={
                    schedule.lastStatus === 'failed'
                      ? 'destructive'
                      : schedule.enabled
                        ? 'secondary'
                        : 'outline'
                  }
                >
                  {schedule.lastStatus === undefined
                    ? t('scheduleStatus.pending')
                    : t(STATUS_KEY[schedule.lastStatus])}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>
                  {t('options.scheduleNextRun')}: {formatDate(schedule.nextRunAt, locale)}
                </span>
                {schedule.lastError === undefined ? null : (
                  <span
                    className={
                      schedule.lastStatus === 'skipped'
                        ? 'text-muted-foreground'
                        : 'text-destructive'
                    }
                  >
                    {scheduleErrorLabel(schedule.lastError, t)}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="xs" variant="outline" onClick={() => onRun(schedule.id)}>
                  {t('options.scheduleRunNow')}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => onToggle(schedule)}>
                  {schedule.enabled ? t('options.scheduleDisable') : t('options.scheduleEnable')}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => onEdit(schedule)}>
                  {t('options.scheduleEdit')}
                </Button>
                <Button size="xs" variant="destructive" onClick={() => onDelete(schedule.id)}>
                  {t('options.scheduleDelete')}
                </Button>
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}

interface PacingStatusProps {
  state: ExtensionState | null;
  locale: string;
  t: Translate;
  onClear: (platform: string) => void;
}

function PacingStatus({ state, locale, t, onClear }: PacingStatusProps) {
  const pacing = state?.pacing ?? [];
  return (
    <Card size="sm">
      <CardHeader>
        <CardTitle>{t('options.pacingTitle')}</CardTitle>
        <CardDescription>{t('options.pacingDescription')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {pacing.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('options.pacingNormal')}</p>
        ) : (
          pacing.map((item) => {
            const cooldown =
              item.cooldownUntil !== undefined && Date.parse(item.cooldownUntil) > Date.now();
            const paused = item.requiresUser === true;
            return (
              <div
                key={item.platform}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
              >
                <div className="min-w-0 text-xs">
                  <p className="font-medium capitalize">{item.platform}</p>
                  <p className="text-muted-foreground">
                    {t('options.pacingBudget', {
                      hourly: item.hourlyUsed,
                      daily: item.dailyUsed,
                    })}
                  </p>
                  {cooldown ? (
                    <p className="text-amber-600">
                      {t('options.pacingCooldown', {
                        until: formatDate(item.cooldownUntil ?? '', locale),
                      })}
                    </p>
                  ) : null}
                  {paused ? (
                    <p className="text-destructive">{t('options.pacingRequiresUser')}</p>
                  ) : null}
                </div>
                {paused || cooldown ? (
                  <Button size="xs" variant="outline" onClick={() => onClear(item.platform)}>
                    {t('options.pacingClear')}
                  </Button>
                ) : (
                  <Badge variant="secondary">{t('options.pacingHealthy')}</Badge>
                )}
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}

function scheduleErrorLabel(error: string, t: Translate): string {
  const key = `scheduleError.${error}`;
  return hasMessage(key) ? t(key) : error;
}

function formatCadence(cadence: ScheduleCadence, t: Translate, locale: string): string {
  switch (cadence.type) {
    case 'daily':
      return t('options.cadenceDailyAt', { time: cadence.time });
    case 'weekly':
      return t('options.cadenceWeeklyAt', {
        days: cadence.weekdays
          .map((day) => weekdayLabel(day, locale))
          .join(locale.toLowerCase().startsWith('zh') ? '、' : ', '),
        time: cadence.time,
      });
    case 'interval':
      return t('options.cadenceEvery', { minutes: cadence.minutes });
  }
}

/** Localized weekday name without hard-coded 周0…周6 labels. */
function weekdayLabel(day: number, locale: string): string {
  // 2024-01-07 is a Sunday; adding the day offset stays within one week.
  const sundayUtc = Date.UTC(2024, 0, 7);
  return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(
    new Date(sundayUtc + day * 24 * 60 * 60_000),
  );
}

function formatDate(value: string, locale: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}

interface FieldProps {
  label: string;
  children: ReactNode;
}

function Field({ label, children }: FieldProps) {
  return (
    <label className="block space-y-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

interface NativeSelectProps {
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
}

function NativeSelect({ value, options, onChange }: NativeSelectProps) {
  return (
    <select
      className="h-8 w-full rounded-lg border border-input bg-transparent px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    >
      {options.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
}

function Segmented<T extends string>({ label, value, options, onChange }: SegmentedProps<T>) {
  return (
    <div className="flex items-center gap-2">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div
        className="inline-flex items-center gap-1 rounded-lg bg-muted p-[3px]"
        role="group"
        aria-label={label}
      >
        {options.map((option) => (
          <Button
            key={option.value}
            size="xs"
            variant={option.value === value ? 'secondary' : 'ghost'}
            aria-pressed={option.value === value}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function StatusBadge({ state }: { state: ExtensionState }) {
  const { t } = useExtensionI18n();
  const label = t(CONNECTION_LABEL_KEY[state.connection]);
  if (state.connection === 'connected') {
    return <Badge>{label}</Badge>;
  }
  const destructive = state.connection === 'desktop-offline' || state.connection === 'unauthorized';
  return <Badge variant={destructive ? 'destructive' : 'secondary'}>{label}</Badge>;
}
