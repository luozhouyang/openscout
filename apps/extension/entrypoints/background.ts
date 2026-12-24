import {
  CollectResultAckPayloadSchema,
  CollectTaskPayloadSchema,
  DESKTOP_FOCUS_ENVELOPE_TYPE,
  ExecutionDispatchPayloadSchema,
  QuickCollectAckPayloadSchema,
  ResultBatchAckPayloadSchema,
  ResultBatchRejectPayloadSchema,
  SESSION_CAPTURE_FEATURE,
  SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE,
  SessionCollectAckPayloadSchema,
  type AuthState,
  type BusinessEnvelope,
  type CollectionFailure,
  type ExecutionDispatchPayload,
  type MessageEnvelope,
  type ResultBatchAckPayload,
  type ResultBatchRejectPayload,
  type SessionCollectPayload,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';
import { browser, type Browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';

import { EventRouter } from '../messaging/event-router';
import {
  broadcastState,
  onInternalRequest,
  type ExtensionState,
  type InternalRequest,
  type InternalResponse,
} from '../messaging/internal';
import {
  ChannelClient,
  type ChannelClientStatus,
  type ChannelConnectOptions,
  type ConnectionStatus,
} from '../messaging/channel-client';
import { OutboundMessenger, type CommandAckPayload } from '../messaging/outbound';
import { getPlatformEntry, isPlatformId } from '../src/platforms/catalog.ts';
import {
  parsePlatformStatusReport,
  type PlatformStatusReportMessage,
} from '../src/platforms/reporting.ts';
import {
  PLATFORM_DISABLED_ERROR_CODE,
  PlatformStatusStore,
  isPlatformEnabled,
  type PlatformStatusTable,
} from '../src/platforms/status.ts';
import { QUICK_TARGET_MESSAGE, QUICK_TOAST_MESSAGE } from '../quick-add/messages';
import {
  createQuickAddMenu,
  ensureQuickAddMenu,
  hasQuickAddFeature,
  QUICK_ADD_MENU_ID,
  updateQuickAddMenu,
} from '../quick-add/menu';
import { QuickAddService } from '../quick-add/quick-add';
import type { CachedTarget } from '../quick-add/target';
import { shouldAutoReconnect } from '../messaging/reconnect-policy';
import {
  createBackgroundSocial,
  isSocialRuntimeMessage,
  type BackgroundSocial,
} from '../src/host/social/background-social.ts';
import {
  isSocialDebugCaptureEnabled,
  SOCIAL_DEBUG_CAPTURE_STORAGE_KEY,
} from '../src/host/social/debug-capture.ts';
import { ScheduleRunner } from '../src/runtime/schedules/schedule-runner.ts';
import { ScheduleStore } from '../src/runtime/schedules/schedule-store.ts';
import { ScheduleService } from '../src/runtime/schedules/schedule-service.ts';
import { CheckpointStore } from '../src/host/storage/checkpoint-store.ts';
import type { TaskRecord } from '../src/host/storage/db.ts';
import { ExecutionStore } from '../src/host/storage/execution-store.ts';
import { migrateLegacyStorage } from '../src/host/storage/migration.ts';
import { ResultBatchStore } from '../src/host/storage/result-batch-store.ts';
import { ResultStore } from '../src/host/storage/result-store.ts';
import { SocialTaskStore } from '../src/host/storage/social-task-store.ts';
import { TaskStore } from '../src/host/storage/task-store.ts';
import { socialAdapterRegistry } from '../src/platforms/social-registry.ts';
import { CaptureSessionReplay } from '../src/runtime/task/capture-session-replay.ts';
import { CaptureSessionService } from '../src/runtime/task/capture-session-service.ts';
import {
  taskCompletedEnvelope,
  type ExtractPageInput,
  type ExtractPageResult,
} from '../src/runtime/task/dispatcher.ts';
import { TaskEngine } from '../src/runtime/task/engine.ts';
import { parsePageCheckpoint } from '../src/runtime/task/checkpoints.ts';
import { isSameNavigationTarget, toPageResult } from '../src/runtime/task/page-runtime.ts';
import { DEFAULT_PACING_POLICIES, PacingService } from '../src/runtime/task/pacing.ts';
import { buildCollectionFailure } from '../src/runtime/task/task-failure.ts';
import { PacingStore } from '../src/host/execution/pacing-store.ts';
import {
  normalizeChunkIndex,
  type ResultBatchRecord,
} from '../src/runtime/task/execution-model.ts';
import { recoverInterruptedTasks } from '../src/runtime/task/recovery.ts';
import { Scheduler } from '../src/runtime/task/scheduler.ts';
import { shouldCloseTaskTab } from '../src/runtime/task/tab-scope.ts';
import { TabManager } from '../src/host/execution/tab-manager.ts';
import { terminalEnvelopeTasks } from '../src/runtime/task/terminal-replay.ts';

/** Content-script message that asks the page runtime for one extraction pass. */
export const COLLECT_PAGE_MESSAGE = 'pi.collect';

const TERMINAL_TASK_STATUSES: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/** Gives a reload/navigation time to discard the previous content script. */
const TAB_NAVIGATION_SETTLE_MS = 150;
/** Liveness signal cadence while a collection task is running. */
export const TASK_HEARTBEAT_INTERVAL_MS = 10_000;
/** How long a launched desktop app may take to open its channel. */
const DESKTOP_LAUNCH_TIMEOUT_MS = 8_000;

export interface ExtensionRuntimeOptions {
  /** Test seam for the desktop websocket; production builds a real client. */
  createChannel?: () => ChannelClient;
}

/**
 * Background service worker.
 *
 * MV3 can stop this context at any time, so the runtime is rebuilt on every
 * start from IndexedDB; nothing is cached in module memory across wakeups.
 */
export class ExtensionRuntime {
  private store!: TaskStore;
  private results!: ResultStore;
  private checkpoints!: CheckpointStore;
  private executions!: ExecutionStore;
  private resultBatches!: ResultBatchStore;
  private tasks!: TaskEngine;
  private scheduler!: Scheduler;
  private tabs!: TabManager;
  private channelClient: ChannelClient | null = null;
  private messenger: OutboundMessenger | null = null;
  private quickAdd!: QuickAddService;
  private sessions!: CaptureSessionService;
  private social!: BackgroundSocial;
  private platformStatus!: PlatformStatusStore;
  private sessionReplay!: CaptureSessionReplay;
  private sessionReplayInFlight: Promise<void> | null = null;
  private sessionReplayTimer: ReturnType<typeof setTimeout> | null = null;
  private sessionReplayBackoffMs = 2_000;
  /** Set by rate-limit acks during the current pass. */
  private sessionReplayRateLimited = false;
  /** Wall-clock guard so accepted acks cannot erase a recent rate-limit backoff. */
  private sessionReplayRateLimitedAt = 0;
  private schedules!: ScheduleService;
  private scheduleRunner!: ScheduleRunner;
  private pacing!: PacingService;
  private pacingStore!: PacingStore;
  private readonly router = new EventRouter();
  private readonly announcedTasks = new Set<string>();
  private readonly announcedTerminal = new Set<string>();
  /** Bounded commandId → ACK cache so desktop retries never re-run a command. */
  private readonly commandAcks = new Map<string, CommandAckPayload>();
  private readonly heartbeatTimers = new Map<string, ReturnType<typeof setInterval>>();
  private readonly taskLeaseMs = new Map<string, number>();
  private activeTabId: number | null = null;
  private activeTabTaskId: string | null = null;
  private tickQueue: Promise<void> = Promise.resolve();
  private connection: ChannelClientStatus = { status: 'disconnected' };
  private started: Promise<void> | null = null;
  private initialized = false;
  /** Serializes explicit re-authorization clicks into one handshake. */
  private repairInFlight: Promise<void> | null = null;
  /** Survives a rebind so a later automatic reconnect still requests repair. */
  private repairPending = false;
  private readonly createChannel: () => ChannelClient;

  constructor(options: ExtensionRuntimeOptions = {}) {
    this.createChannel = options.createChannel ?? (() => new ChannelClient({}));
  }

  /** Idempotent bootstrap shared by messages, alarms and startup. */
  start(): Promise<void> {
    if (this.started === null) {
      this.started = this.bootstrap().catch((error: unknown) => {
        // A failed bootstrap must be retried by the next message/wakeup
        // instead of being cached as a permanently rejected promise.
        this.started = null;
        throw error;
      });
    }
    return this.started;
  }

  async handleRequest(
    request: InternalRequest,
    sender?: Browser.runtime.MessageSender,
  ): Promise<InternalResponse> {
    try {
      await this.start();

      switch (request.action) {
        case 'state.request':
          return { ok: true, state: await this.snapshot() };
        case 'task.pause':
          // The active runner observes the paused state at the next page
          // boundary and releases the scheduler slot itself, so no second task
          // can start while this page is still being persisted.
          await this.tasks.pause(request.taskId);
          return { ok: true, state: await this.snapshot() };
        case 'task.resume':
          await this.tasks.resume(request.taskId, { execute: false });
          await this.scheduler.kick();
          return { ok: true, state: await this.snapshot() };
        case 'task.cancel':
          await this.tasks.cancel(request.taskId);
          // Only the task that owns the active tab may close it. Cancelling a
          // queued/paused sibling must not abort the running collection.
          await this.closeActiveTab(request.taskId);
          return { ok: true, state: await this.snapshot() };
        case 'channel.reconnect':
          await this.reconnect();
          await this.scheduler.kick();
          return { ok: true, state: await this.snapshot() };
        case 'channel.repair': {
          // A pending pairing owns the desktop dialog. Reconnecting again
          // would drop that socket and leave the approval orphaned.
          if (this.connection.status === 'pairing' || this.connection.status === 'connected') {
            return { ok: true, state: await this.snapshot() };
          }
          // Explicit re-authorization: the next hello carries `repair` so the
          // desktop can replace a stale pairing and open its Allow dialog. The
          // channel client keeps that intent across an offline desktop.
          // Concurrent clicks share one handshake instead of racing sockets.
          this.repairPending = true;
          if (this.repairInFlight === null) {
            this.repairInFlight = this.reconnect({ repair: true }).finally(() => {
              this.repairInFlight = null;
            });
          }
          await this.repairInFlight;
          return { ok: true, state: await this.snapshot() };
        }
        case 'desktop.open': {
          if (this.channelClient === null || !this.channelClient.isReady) {
            return {
              ok: false,
              code: openDesktopCode(this.connection.status),
              error: openDesktopHint(this.connection.status),
            };
          }
          this.sendDesktopFocus();
          return { ok: true, state: await this.snapshot() };
        }
        case 'desktop.launch': {
          // The caller opens the custom scheme (it owns the user gesture);
          // this handler only waits for the desktop to come up and focuses it.
          const deadline = Date.now() + DESKTOP_LAUNCH_TIMEOUT_MS;
          while (Date.now() < deadline) {
            if (this.channelClient !== null && this.channelClient.isReady) {
              this.sendDesktopFocus();
              return { ok: true, state: await this.snapshot() };
            }
            if (this.connection.status === 'pairing') {
              // The desktop is up and waiting for the user to allow this
              // extension. Return immediately: waiting for `ready` would time
              // out while the Allow dialog is still open, and the popup only
              // needs the pairing state to render its guidance.
              return { ok: true, state: await this.snapshot() };
            }
            if (this.connection.status === 'unauthorized') {
              // A stale authorization never becomes ready by waiting; the user
              // must click "重新授权" first. Fail now instead of after 8s.
              return {
                ok: false,
                code: 'DESKTOP_UNAUTHORIZED',
                error: openDesktopHint('unauthorized'),
              };
            }
            await this.sleep(400);
          }
          return {
            ok: false,
            code: 'DESKTOP_LAUNCH_TIMEOUT',
            error: '已尝试启动桌面应用，但连接超时。请手动打开后再试。',
          };
        }
        case 'session.start': {
          if (shouldRejectCollectionTask(await this.platformStatus.load(), request.platform)) {
            return {
              ok: false,
              code: PLATFORM_DISABLED_ERROR_CODE,
              error: `the ${request.platform} platform is disabled in the extension popup`,
            };
          }
          try {
            await this.sessions.start({
              sessionId: request.sessionId,
              platform: request.platform,
              ...(request.query === undefined ? {} : { query: request.query }),
              url: request.url,
              ...(request.authState === undefined ? {} : { authState: request.authState }),
              ...(sender?.tab?.id === undefined ? {} : { sourceTabId: sender.tab.id }),
            });
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : 'Invalid session start',
              code: error instanceof AppError ? error.code : 'INVALID_INPUT',
            };
          }
          await this.publish();
          return { ok: true, state: await this.snapshot() };
        }
        case 'session.append': {
          try {
            const outcome = await this.sessions.append({
              sessionId: request.sessionId,
              platform: request.platform,
              pageUrl: request.pageUrl,
              batchIndex: request.batchIndex,
              records: request.records,
              extractedAt: request.extractedAt,
              ...(request.authState === undefined ? {} : { authState: request.authState }),
              ...(request.warnings === undefined ? {} : { warnings: request.warnings }),
              ...(request.completeness === undefined ? {} : { completeness: request.completeness }),
            });
            if (!outcome.ok) {
              await this.publish();
              return { ok: false, code: outcome.code, error: outcome.message };
            }
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : 'Invalid session batch',
              code: error instanceof AppError ? error.code : 'INVALID_INPUT',
            };
          }
          await this.publish();
          return { ok: true, state: await this.snapshot() };
        }
        case 'session.stop':
          await this.sessions.stop(request.sessionId, request.errorCode);
          await this.publish();
          this.scheduleSessionReplay(0, true);
          return { ok: true, state: await this.snapshot() };
        case 'session.retry-sync': {
          const cleared = await this.sessions.retrySync(request.sessionId);
          await this.publish();
          if (cleared !== undefined) {
            this.scheduleSessionReplay(0, true);
          }
          return { ok: true, state: await this.snapshot() };
        }
        case 'social.session.pending': {
          // Reading is side-effect free: the popup may reload while the
          // request is still waiting for the user's click.
          return {
            ok: true,
            state: await this.snapshot(),
            pending: this.social.takePendingSessionRequest() ?? null,
          };
        }
        case 'platform.status.list':
          return { ok: true, state: await this.snapshot() };
        case 'platform.status.setEnabled': {
          const entry = getPlatformEntry(request.platform);
          if (entry === undefined) {
            return { ok: false, code: 'INVALID_INPUT', error: 'Unknown platform' };
          }
          if (entry.availability === 'unavailable' && request.enabled) {
            return {
              ok: false,
              code: 'PLATFORM_UNAVAILABLE',
              error: entry.unavailableReason ?? 'Platform is not available yet',
            };
          }
          await this.platformStatus.setEnabled(entry.id, request.enabled);
          await this.publish();
          return { ok: true, state: await this.snapshot() };
        }
        case 'platform.status.loginOpened': {
          const entry = getPlatformEntry(request.platform);
          if (entry === undefined) {
            return { ok: false, code: 'INVALID_INPUT', error: 'Unknown platform' };
          }
          await this.platformStatus.markLoginOpened(
            entry.id,
            new Date().toISOString(),
            request.tabId,
          );
          await this.publish();
          return { ok: true, state: await this.snapshot() };
        }
        case 'social.debug.status': {
          // The raw buffer never passes through the background: only the
          // persisted dev toggle is read here. The popup asks the active tab
          // directly for counts and the export payload.
          const stored = await browser.storage.local.get(SOCIAL_DEBUG_CAPTURE_STORAGE_KEY);
          return {
            ok: true,
            state: await this.snapshot(),
            debug: {
              enabled: isSocialDebugCaptureEnabled(stored[SOCIAL_DEBUG_CAPTURE_STORAGE_KEY]),
            },
          };
        }
        case 'social.debug.setEnabled': {
          // The content script observes this key through storage.onChanged and
          // clears its buffer when recording is turned off.
          await browser.storage.local.set({
            [SOCIAL_DEBUG_CAPTURE_STORAGE_KEY]: request.enabled,
          });
          return {
            ok: true,
            state: await this.snapshot(),
            debug: { enabled: request.enabled },
          };
        }
        case 'social.session.start': {
          const started = await this.social.startSession(request.requestId);
          if (!started.ok) {
            return { ok: false, code: started.code, error: started.message };
          }
          await this.publish();
          return {
            ok: true,
            state: await this.snapshot(),
            session: { sessionId: started.sessionId, tabId: started.tabId },
          };
        }
        case 'schedule.save': {
          try {
            await this.schedules.save(request.schedule);
          } catch (error) {
            return {
              ok: false,
              error: error instanceof Error ? error.message : 'Invalid schedule',
              code: error instanceof AppError ? error.code : 'INVALID_INPUT',
            };
          }
          await this.refreshReminders();
          return { ok: true, state: await this.snapshot() };
        }
        case 'schedule.remove':
          await this.schedules.remove(request.scheduleId);
          await this.refreshReminders();
          return { ok: true, state: await this.snapshot() };
        case 'schedule.acknowledge':
          await this.schedules.acknowledgeReminders();
          await this.refreshReminders();
          return { ok: true, state: await this.snapshot() };
        case 'pacing.clear':
          await this.pacing.clearRequiresUser(request.platform);
          // A plan skipped while the platform was paused should get a chance
          // on the next tick rather than waiting for its next cadence.
          void this.tickSchedules();
          return { ok: true, state: await this.snapshot() };
        case 'schedule.run': {
          const schedule = await this.schedules.runNow(request.scheduleId);
          if (schedule === undefined) {
            return {
              ok: false,
              error: 'Schedule not found or already running',
              code: 'INVALID_INPUT',
            };
          }
          if (shouldRejectCollectionTask(await this.platformStatus.load(), schedule.platform)) {
            return {
              ok: false,
              code: PLATFORM_DISABLED_ERROR_CODE,
              error: `the ${schedule.platform} platform is disabled in the extension popup`,
            };
          }
          const blocked = await this.pacing.isBlocked(schedule.platform);
          if (blocked !== undefined) {
            return {
              ok: false,
              error: `Automatic collection is paused for ${schedule.platform} (${blocked})`,
              code: blocked,
            };
          }
          const started = await this.scheduleRunner.run(schedule);
          if (!started) {
            return {
              ok: false,
              error: 'A collection task is already running or the schedule cannot start',
              code: 'RATE_LIMITED',
            };
          }
          return { ok: true, state: await this.snapshot() };
        }
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  private async bootstrap(): Promise<void> {
    this.store = await TaskStore.open();
    this.results = await ResultStore.open();
    this.checkpoints = await CheckpointStore.open();
    this.executions = await ExecutionStore.open();
    this.resultBatches = await ResultBatchStore.open();
    await migrateLegacyStorage();

    this.platformStatus = new PlatformStatusStore();
    this.pacingStore = new PacingStore();
    this.pacing = new PacingService({
      load: () => this.pacingStore.load(),
      save: (state) => this.pacingStore.save(state),
      policies: DEFAULT_PACING_POLICIES,
    });
    const scheduleStore = new ScheduleStore();
    this.schedules = new ScheduleService({
      load: () => scheduleStore.load(),
      save: (schedules) => scheduleStore.save(schedules),
    });

    this.quickAdd = new QuickAddService({
      store: this.store,
      send: (request) => this.messenger?.quickCaptureRequest(request),
      capability: () => ({
        featuresSeen: this.connection.featuresSeen,
        features: this.connection.features,
      }),
      toast: (tabId, message, tone) => this.toast(tabId, message, tone),
      isPlatformEnabled: (platform) => this.platformStatus.isEnabled(platform),
    });
    this.sessions = new CaptureSessionService({
      store: this.store,
      results: this.results,
      send: (payload) => this.sendSessionPayload(payload),
    });
    this.sessionReplay = new CaptureSessionReplay({
      store: this.store,
      results: this.results,
      send: (payload) => this.sendSessionPayload(payload),
    });

    const cached = await browser.storage.local.get('desktopFeatures');
    const cachedFeatures = (cached['desktopFeatures'] as { features?: string[] } | undefined)
      ?.features;
    if (cachedFeatures !== undefined) {
      updateQuickAddMenu({ featuresSeen: true, features: cachedFeatures });
    }

    this.tabs = new TabManager();
    const restoredTabs = await this.tabs.restore();
    // A worker restart has no task-to-tab mapping, so orphaned collection tabs
    // are closed. Recovered tasks open a fresh tab from their checkpoint.
    for (const tabId of restoredTabs) {
      await this.tabs.closeTaskTab(tabId);
    }

    this.tasks = new TaskEngine({
      collection: {
        store: this.store,
        results: this.results,
        checkpoints: this.checkpoints,
        executions: this.executions,
        resultBatches: this.resultBatches,
        extract: (input) => this.extractPage(input),
        maxPages: 10,
        beforePage: async (input) => this.pacing.wait(input.platform),
        afterPageFailure: async (input, error) => {
          await this.pacing.recordFailure(input.platform, pacingFailureCode(error));
        },
        shouldYield: async (task) =>
          task.action === 'reviews' && (await this.store.hasHigherPriorityAccepted(task)),
        onChange: (task) => {
          this.publishTaskChange(task);
          void this.publish();
        },
        onResult: (outcome, batch) => {
          // Local scheduled runs are never addressed to the desktop; trusting
          // their random taskId would make the desktop drop the envelope.
          if (outcome.task !== undefined && !shouldSendTaskEnvelope(outcome.task)) {
            return;
          }
          // Results are persisted before this callback runs; the channel client
          // queues while disconnected and replays on reconnect. Progress is
          // emitted by `recordProgress` right after the chunk is committed.
          this.messenger?.sendResult(outcome.record, outcome.task, batch);
        },
      },
      social: {
        tabs: this.tabs,
        sendEnvelope: (envelope) => this.channelClient?.send(envelope),
        registry: socialAdapterRegistry,
        store: new SocialTaskStore(),
      },
    });

    this.social = createBackgroundSocial({
      tabs: this.tabs,
      sendEnvelope: (envelope) => this.channelClient?.send(envelope),
      sendBatch: (payload) => this.messenger?.socialBatch(payload),
      sendStatus: (status) => this.messenger?.socialStatus(status),
      isPlatformEnabled: (platform) => this.platformStatus.isEnabled(platform),
      dispatcher: this.tasks.social,
      registry: socialAdapterRegistry,
    });

    this.scheduler = new Scheduler({
      store: this.store,
      maxTabs: 1,
      startTask: (task) => {
        this.startTask(task);
      },
      onRecovery: async () => {
        // An active runner owns its checkpoint; recovering it would only
        // rewrite the status it is already driving.
        if (this.scheduler.idle) {
          await recoverInterruptedTasks({
            store: this.store,
            checkpoints: this.checkpoints,
            executions: this.executions,
          });
        }
        await this.publish();
      },
      onChannelReconnect: async () => {
        // The alarm may only retry transient disconnects. `unauthorized` and
        // `pairing` are terminal-ish: retrying would re-request pairing on the
        // desktop every 30s (stealing focus) or replay a known-bad token. The
        // user's explicit reconnect action bypasses this gate.
        if (
          this.channelClient === null ||
          (!this.channelClient.connected && shouldAutoReconnect(this.connection.status))
        ) {
          // Carry an explicit repair request across the alarm's rebind, so a
          // slow desktop launch still opens the Allow dialog.
          await this.reconnect({ repair: this.repairPending });
        }
      },
    });
    this.scheduleRunner = new ScheduleRunner({
      schedules: this.schedules,
      scheduler: this.scheduler,
      dispatcher: this.tasks,
      pacing: this.pacing,
      isPlatformEnabled: (platform) => this.platformStatus.isEnabled(platform),
      onReminderCount: (count) => this.updateReminderBadge(count),
      onStateChanged: () => this.publish(),
      onError: (message, error) => console.error(message, error),
    });
    this.scheduler.registerAlarms();
    this.scheduler.attach();
    // One periodic tick for every schedule; per-plan one-shot alarms would
    // run into Chrome's alarm limit and leak after edits.
    void browser.alarms.create('schedule-tick', { periodInMinutes: 1 });

    this.router.subscribe('dispatcher', (envelope) => {
      void this.handleDesktopMessage(envelope);
    });
    this.router.subscribeExecution('dispatcher', (envelope) => {
      void this.handleDesktopExecutionMessage(envelope);
    });
    this.router.subscribe('popup', () => {
      void this.publish();
    });
    this.router.subscribe('overlay', (envelope) => {
      void this.forwardToOverlay(envelope);
    });

    await recoverInterruptedTasks({
      store: this.store,
      checkpoints: this.checkpoints,
      executions: this.executions,
    });
    // Recovered/queued tasks may wait behind another platform; restart their
    // lease-refresh intervals on worker bootstrap, not only when they start.
    for (const task of await this.store.list()) {
      if (
        (task.status === 'accepted' || task.status === 'running') &&
        task.kind !== 'quick' &&
        task.kind !== 'session' &&
        shouldSendTaskEnvelope(task)
      ) {
        this.startHeartbeat(task.taskId);
      }
    }
    await this.schedules.reconcile(await this.store.list());
    await this.schedules.catchUp(180);

    this.bindChannel();
    await this.channelClient?.connect();
    // A worker that died after committing a result chunk but before its
    // envelope left the outbox heals here; duplicates are idempotent.
    await this.replayPersistedResults();
    // A worker that died after persisting a terminal state but before its
    // envelope left the outbox heals here; the desktop ignores duplicates.
    await this.replayTerminalEnvelopes();
    await this.quickAdd.prune();
    if (this.canReplayQuickAdds()) {
      await this.quickAdd.replay(20);
    }
    await this.sessionReplay.prune();

    this.initialized = true;
    await this.publish();

    // Recovered tasks are `accepted`; start the oldest immediately instead of
    // waiting for the next one-minute recovery alarm.
    void this.scheduler.kick();
    // Catch-up runs inside the grace window are intentionally left due, so the
    // normal tick path dispatches them (and records reminders) exactly once.
    void this.tickSchedules();
  }

  private bindChannel(): void {
    this.channelClient?.disconnect();
    const client = this.createChannel();
    this.channelClient = client;
    this.messenger = new OutboundMessenger(client);

    client.onStatus((status) => {
      this.connection = status;
      // A repair ends only when the desktop accepts the new token or gives a
      // final rejection; transient offline/connecting states keep waiting.
      if (status.status === 'connected' || status.status === 'unauthorized') {
        this.repairPending = false;
      }
      if (status.featuresSeen === true) {
        void browser.storage.local.set({
          desktopFeatures: {
            features: status.features ?? [],
            seenAt: new Date().toISOString(),
          },
        });
      }
      updateQuickAddMenu({
        featuresSeen: status.featuresSeen,
        features: status.features,
      });
      if (status.status === 'connected' && canSendSessionEnvelopes(status)) {
        // Replay starts only from a positive, ready capability: never before
        // `channel.ready`, and never into an older desktop that lacks the
        // feature (the shared outbox must not receive session envelopes).
        this.scheduleSessionReplay(0);
      }
      void this.publish();
    });
    client.onEnvelope((envelope) => {
      this.router.dispatch(envelope);
    });
    client.onExecutionEnvelope?.((envelope) => {
      this.router.dispatchExecution(envelope);
    });
  }

  private async reconnect(options: ChannelConnectOptions = {}): Promise<void> {
    if (options.repair === true) {
      // Reuse the live client: rebinding would close a socket that is already
      // showing the desktop's Allow dialog.
      if (this.channelClient === null) {
        this.bindChannel();
      }
      await this.channelClient?.connect({ repair: true });
    } else {
      this.bindChannel();
      await this.channelClient?.connect();
    }
    await this.publish();
    await this.replayPersistedResults();
    await this.replayTerminalEnvelopes();
    await this.quickAdd.prune();
    if (this.canReplayQuickAdds()) {
      await this.quickAdd.replay(20);
    }
  }

  /** One-minute alarm: drain pending quick adds while the desktop is connected. */
  async replayQuickAdds(): Promise<void> {
    await this.start();
    if (this.connection.status !== 'connected' || !this.canReplayQuickAdds()) {
      return;
    }
    await this.quickAdd.prune();
    await this.quickAdd.replay(20);
  }

  /**
   * A known older desktop advertised no `collect.quick`; replaying to it would
   * only be dropped as an unknown envelope. Unknown capability (no handshake
   * yet) is allowed because the channel client queues until the first ready.
   */
  private canReplayQuickAdds(): boolean {
    return this.connection.featuresSeen !== true || hasQuickAddFeature(this.connection);
  }

  private sendSessionPayload(payload: SessionCollectPayload): void {
    deliverSessionPayload(
      this.connection,
      (value) => this.messenger?.sessionCollect(value),
      payload,
    );
  }

  /**
   * Schedules one bounded replay pass.
   *
   * Only connected desktops that positively advertised `collect.session`
   * receive session envelopes. IndexedDB remains the source of truth until
   * then, so no session data enters the shared channel outbox before ready.
   */
  scheduleSessionReplay(delayMs = 0, force = false): void {
    if (this.sessionReplay === undefined || !canSendSessionEnvelopes(this.connection)) {
      return;
    }
    if (this.sessionReplayTimer !== null) {
      if (force || delayMs > 0) {
        clearTimeout(this.sessionReplayTimer);
      } else {
        return;
      }
    }
    this.sessionReplayTimer = setTimeout(() => {
      this.sessionReplayTimer = null;
      if (this.sessionReplayInFlight !== null) {
        this.scheduleSessionReplay(500);
        return;
      }
      void this.runSessionReplayPass();
    }, delayMs);
  }

  private async runSessionReplayPass(): Promise<void> {
    if (this.sessionReplayInFlight !== null) {
      return;
    }
    if (!canSendSessionEnvelopes(this.connection)) {
      return;
    }

    const run = this.sessionReplay
      .replay()
      .then((pass) => {
        if (!pass.hasMore) {
          this.sessionReplayBackoffMs = 2_000;
          this.sessionReplayRateLimited = false;
          this.sessionReplayRateLimitedAt = 0;
          return;
        }
        this.sessionReplayBackoffMs = this.sessionReplayRateLimited
          ? Math.min(30_000, this.sessionReplayBackoffMs * 2)
          : 1_000;
        this.sessionReplayRateLimited = false;
        const jitter = Math.floor(Math.random() * 250);
        this.scheduleSessionReplay(this.sessionReplayBackoffMs + jitter);
      })
      .catch((error: unknown) => {
        console.error('[background] failed to replay session batches', error);
        this.sessionReplayBackoffMs = Math.min(30_000, this.sessionReplayBackoffMs * 2);
        const jitter = Math.floor(Math.random() * 250);
        this.scheduleSessionReplay(this.sessionReplayBackoffMs + jitter);
      })
      .finally(() => {
        this.sessionReplayInFlight = null;
      });
    this.sessionReplayInFlight = run;
    await run;
  }

  /**
   * Completes sessions owned by a tab the user closed. A worker bootstrap
   * deliberately leaves running sessions alone; a definitive tab removal is
   * the only automatic interruption source.
   */
  /** Routes one content-script message to the social owner when it is social. */
  async handleSocialRuntimeMessage(
    message: unknown,
    sender: Browser.runtime.MessageSender,
  ): Promise<unknown> {
    if (!isSocialRuntimeMessage(message)) {
      return undefined;
    }
    await this.start();
    return this.social.handleRuntimeMessage(message, sender);
  }

  async handleTabClosed(tabId: number): Promise<void> {
    await this.start();
    // Closing the login tab ends the waiting window immediately; otherwise the
    // row would claim "waiting for login" until its 10-minute bound.
    const clearedLogin = await this.platformStatus.clearLoginTab(tabId);
    // A closed tab can never receive a social batch ack; forget its bindings
    // so the bounded map does not hold stale entries until the TTL.
    this.social.handleTabClosed(tabId);
    const stopped = await this.sessions.handleSourceTabClosed(tabId);
    if (clearedLogin || stopped.length > 0) {
      await this.publish();
    }
    if (stopped.length > 0) {
      this.scheduleSessionReplay(0, true);
    }
  }

  /**
   * Re-emits terminal envelopes after a reconnect/worker restart. The desktop
   * handles duplicates idempotently, and this is what stops a task that
   * finished just before a crash from being re-collected as a duplicate
   * `collect.task`.
   */
  private async replayTerminalEnvelopes(): Promise<void> {
    for (const task of terminalEnvelopeTasks(await this.store.list())) {
      if (!shouldReplayTerminalTask(task)) {
        // Local scheduled runs must never surface as unknown desktop tasks.
        continue;
      }
      if (task.status === 'completed') {
        this.channelClient?.send(taskCompletedEnvelope(task));
      } else {
        this.messenger?.taskFailed(task, task.error ?? 'Collection failed');
      }
    }
  }

  /**
   * Re-emits persisted chunks that may have been written just before a worker
   * crash or disconnect. The desktop de-duplicates by `(taskId, pageIndex,
   * chunkIndex)`, so replaying is safe; the channel client queues until ready.
   */
  private async replayPersistedResults(): Promise<void> {
    if (this.messenger === null) {
      return;
    }

    const resultBatches = this.resultBatches;
    const useV2 = this.messenger.supportsResultBatchV2() && resultBatches !== undefined;
    for (const task of await this.store.list()) {
      if (!shouldReplayResults(task)) {
        continue;
      }
      const undelivered = await this.results.listUndeliveredByTask(task.taskId);
      if (!useV2) {
        for (const result of undelivered) {
          this.messenger.collectResult(result);
        }
        continue;
      }

      const batches = await resultBatches.listByTask(task.taskId);
      const covered = new Set(
        batches.map(
          (batch) =>
            `${normalizeChunkIndex(batch.pageIndex)}:${normalizeChunkIndex(batch.chunkIndex)}`,
        ),
      );
      for (const batch of batches) {
        if (batch.ackedAt === undefined) {
          this.messenger.resultBatchRecord(batch);
        }
      }
      // Legacy rows without a v2 batch (pre-mirror data) are converted using
      // the task's attempt/execution identity; chunks already represented in
      // the v2 store are skipped so a chunk is never sent in both protocols.
      for (const result of undelivered) {
        const key = `${normalizeChunkIndex(result.pageIndex)}:${normalizeChunkIndex(result.chunkIndex)}`;
        if (covered.has(key)) {
          continue;
        }
        this.messenger.sendResult(result, task);
      }
    }
  }

  private publishTaskChange(task: TaskRecord): void {
    this.recordScheduleOutcome(task);

    if (task.status === 'paused' || TERMINAL_TASK_STATUSES.has(task.status)) {
      this.stopHeartbeat(task.taskId);
    }

    if (task.status === 'accepted') {
      // A terminal task re-accepted by `rerunStep` (or a paused task resumed)
      // must be announced again so a fresh gateway promise is acknowledged.
      this.announcedTerminal.delete(task.taskId);
      this.announcedTasks.delete(task.taskId);
    }

    if (!shouldSendTaskEnvelope(task)) {
      // Local schedules still want popup/options state, but the desktop never
      // saw their taskId and would drop accepted/progress/completed envelopes.
      this.stopHeartbeat(task.taskId);
      void this.publish();
      return;
    }

    if (task.kind === 'quick' || task.kind === 'session') {
      this.stopHeartbeat(task.taskId);
    } else if (task.status === 'accepted' || task.status === 'running') {
      // Start the lease-refresh interval as soon as the task is accepted so a
      // queued task waiting behind another platform still heartbeats while it
      // sits in the accepted queue. `startHeartbeat` is idempotent per task,
      // so repeated transitions never leak duplicate intervals.
      this.startHeartbeat(task.taskId);
    }

    if (task.status === 'completed' || task.status === 'failed') {
      this.announceTerminal(task, task.status);
      return;
    }

    if (this.messenger === null) {
      return;
    }

    // Announce a task once per worker lifetime; every other transition is a
    // progress event. `task.accepted` never depends on extraction.
    if (task.status === 'accepted' && !this.announcedTasks.has(task.taskId)) {
      this.announcedTasks.add(task.taskId);
      this.messenger.taskAccepted(task);
      return;
    }

    this.messenger.taskProgress(task);
    if (task.status === 'running') {
      // Emit a heartbeat after each committed page in addition to the 10s
      // interval, so the desktop lease is refreshed at progress boundaries.
      this.sendHeartbeat(task);
    }
  }

  /**
   * Emits exactly one terminal envelope per completed/failed task pass.
   *
   * `force` is used when a duplicate `collect.task` arrives: a fresh desktop
   * gateway promise needs its acknowledgement even if the original envelope
   * was already emitted in this worker lifetime.
   */
  private announceTerminal(task: TaskRecord, status: 'completed' | 'failed', force = false): void {
    if (!force && this.announcedTerminal.has(task.taskId)) {
      return;
    }
    this.announcedTerminal.add(task.taskId);

    if (status === 'completed') {
      this.channelClient?.send(taskCompletedEnvelope(task));
      return;
    }

    this.messenger?.taskFailed(task, task.error ?? 'Collection failed');
  }

  /**
   * Starts one task in the background. The scheduler slot stays reserved until
   * the checkpointed runner finishes, so at most one collection tab is active.
   */
  private startTask(task: TaskRecord): void {
    void (async () => {
      // Defense in depth for every scheduler entry (schedules, resumed and
      // recovered tasks): a disabled platform never reaches the extractor.
      if (
        task.platform !== undefined &&
        shouldRejectCollectionTask(await this.platformStatus.load(), task.platform)
      ) {
        const message = `the ${task.platform} platform is disabled in the extension popup`;
        const failure = buildCollectionFailure(
          { code: PLATFORM_DISABLED_ERROR_CODE, message },
          {
            stage: 'platform_gate',
            platform: task.platform,
            taskId: task.taskId,
          },
        );
        await this.failTask(task.taskId, message, PLATFORM_DISABLED_ERROR_CODE, failure);
        await this.scheduler.release(task.taskId);
        return;
      }

      this.startHeartbeat(task.taskId);
      try {
        await this.tasks.run(task.taskId).catch(async (error: unknown) => {
          console.error(`[background] task ${task.taskId} failed outside the runner`, error);
          const failure = buildCollectionFailure(error, {
            stage: 'background',
            ...(task.platform === undefined ? {} : { platform: task.platform }),
            taskId: task.taskId,
          });
          await this.failTask(task.taskId, failure.message, failure.code, failure);
        });
      } finally {
        const latest = await this.store.get(task.taskId);
        // A yielded review task returns to the accepted queue; keep its
        // heartbeat alive while it waits behind higher-priority work. Only a
        // terminal/paused/missing task loses its lease-refresh interval here.
        if (
          latest === undefined ||
          latest.status === 'paused' ||
          TERMINAL_TASK_STATUSES.has(latest.status)
        ) {
          this.stopHeartbeat(task.taskId);
        }
        if (latest === undefined || TERMINAL_TASK_STATUSES.has(latest.status)) {
          await this.closeActiveTab(task.taskId);
        }
        await this.scheduler.release(task.taskId);
      }
    })().catch((error: unknown) => {
      console.error(`[background] task ${task.taskId} could not start`, error);
    });
  }

  private heartbeatIntervalMs(taskId: string): number {
    const leaseMs = this.taskLeaseMs.get(taskId);
    if (leaseMs === undefined) {
      return TASK_HEARTBEAT_INTERVAL_MS;
    }
    // Refresh comfortably inside the desktop lease while staying close to the
    // protocol's 10s cadence.
    return Math.min(TASK_HEARTBEAT_INTERVAL_MS, Math.max(1_000, Math.floor(leaseMs / 3)));
  }

  private startHeartbeat(taskId: string): void {
    if (this.heartbeatTimers.has(taskId)) {
      return;
    }
    const timer = setInterval(() => {
      void this.emitHeartbeat(taskId);
    }, this.heartbeatIntervalMs(taskId));
    this.heartbeatTimers.set(taskId, timer);
  }

  private stopHeartbeat(taskId: string): void {
    const timer = this.heartbeatTimers.get(taskId);
    if (timer === undefined) {
      return;
    }
    clearInterval(timer);
    this.heartbeatTimers.delete(taskId);
  }

  private async emitHeartbeat(taskId: string): Promise<void> {
    const task = await this.store.get(taskId);
    if (task === undefined) {
      this.stopHeartbeat(taskId);
      return;
    }
    if (task.status === 'paused' || TERMINAL_TASK_STATUSES.has(task.status)) {
      this.stopHeartbeat(taskId);
      return;
    }
    if (
      (task.status !== 'running' && task.status !== 'accepted') ||
      task.kind === 'quick' ||
      task.kind === 'session' ||
      !shouldSendTaskEnvelope(task) ||
      this.messenger === null
    ) {
      return;
    }
    this.sendHeartbeat(task);
  }

  private sendHeartbeat(task: TaskRecord): void {
    if (this.messenger === null || task.kind === 'quick' || task.kind === 'session') {
      return;
    }
    const snapshot = this.tasks?.heartbeatSnapshot(task.taskId);
    const pageIndex = snapshot?.pageIndex ?? parsePageCheckpoint(task.checkpoint) ?? 0;
    const phase = snapshot?.phase ?? (task.status === 'accepted' ? 'opening_tab' : 'extracting');
    this.messenger.taskHeartbeat(task, {
      phase,
      pageIndex,
      recordsCollected: task.recordsCollected,
      ...(task.attemptId === undefined ? {} : { attemptId: task.attemptId }),
    });
  }

  private sleep(milliseconds: number): Promise<void> {
    return new Promise((resolve) => {
      setTimeout(resolve, milliseconds);
    });
  }

  /**
   * Returns a tab that is owned by this task.
   *
   * A tab is keyed by task, so a new task never inherits a tab parked on the
   * previous task's last page. The first page of every pass is reloaded even
   * when the URL matches, because the content runtime may have paginated
   * in-place and the resumed page must start from a clean document.
   */
  private async ensureCollectionTab(
    taskId: string,
    url: string,
    firstPage: boolean,
    active: boolean,
  ): Promise<number> {
    if (this.activeTabId !== null) {
      if (this.activeTabTaskId !== taskId) {
        await this.closeActiveTab();
      } else if (!this.tabs.ownsTab(this.activeTabId)) {
        this.activeTabId = null;
        this.activeTabTaskId = null;
        this.scheduler.releaseTab();
      } else {
        const tabId = this.activeTabId;
        let currentUrl: string | undefined;
        try {
          const tab = (await browser.tabs.get(tabId)) as { url?: string };
          currentUrl = tab.url;
        } catch {
          currentUrl = undefined;
        }

        if (currentUrl !== undefined) {
          const navigate = firstPage || (url.length > 0 && currentUrl !== url);
          if (navigate) {
            await browser.tabs.update(tabId, { url });
            await this.sleep(TAB_NAVIGATION_SETTLE_MS);
          }
          return tabId;
        }

        // The user closed the tab while the worker was suspended.
        this.activeTabId = null;
        this.activeTabTaskId = null;
        this.scheduler.releaseTab();
      }
    }

    if (!this.scheduler.reserveTab()) {
      throw new AppError(
        'INTERNAL_ERROR',
        `Collection tab limit (${this.scheduler.tabLimit}) reached`,
      );
    }

    try {
      const tabId = await this.tabs.openTaskTab(url, { active });
      this.activeTabId = tabId;
      this.activeTabTaskId = taskId;
      await this.sleep(TAB_NAVIGATION_SETTLE_MS);
      return tabId;
    } catch (error) {
      this.scheduler.releaseTab();
      throw error;
    }
  }

  /** Runs one page through the content script's extraction runtime. */
  private async extractPage(input: ExtractPageInput): Promise<ExtractPageResult> {
    const task = await this.store.get(input.taskId);
    if (task === undefined || task.status === 'paused' || task.status === 'cancelled') {
      throw new AppError('TASK_CANCELLED', 'Collection task stopped before the next page', {
        retryable: false,
      });
    }

    const tabPolicy = collectionTabPolicy(task.scheduleId, task.action);
    const tabId = await this.ensureCollectionTab(
      input.taskId,
      input.url,
      input.firstPage === true,
      tabPolicy.active,
    );
    // Scheduled runs stay in the background and must not interrupt the user.
    if (tabPolicy.focus) {
      await this.tabs.focusTaskTab(tabId);
    }
    const ready = await this.tabs.waitForContentReady(tabId);

    if (!isSameNavigationTarget(input.url, ready.url)) {
      throw new AppError(
        'BROWSER_DISCONNECTED',
        `The collection tab is on ${ready.url} instead of ${input.url}`,
        {
          retryable: true,
          context: { expectedUrl: input.url, actualUrl: ready.url, pageIndex: input.pageIndex },
        },
      );
    }

    const response: unknown = await browser.tabs.sendMessage(tabId, {
      type: COLLECT_PAGE_MESSAGE,
      taskId: input.taskId,
      platform: input.platform,
      action: input.action,
      url: input.url,
      pageIndex: input.pageIndex,
      ...(input.checkpoint === undefined ? {} : { checkpoint: input.checkpoint }),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(input.marketId === undefined ? {} : { marketId: input.marketId }),
      ...(input.expectedCurrency === undefined ? {} : { expectedCurrency: input.expectedCurrency }),
      ...(input.maxItems === undefined ? {} : { maxItems: input.maxItems }),
      ...(input.expectedAuthState === undefined
        ? {}
        : { expectedAuthState: input.expectedAuthState }),
    });

    const result = toPageResult(response, input);
    if (!isSameNavigationTarget(input.url, result.pageUrl ?? ready.url)) {
      throw new AppError(
        'BROWSER_DISCONNECTED',
        `The page reported ${result.pageUrl ?? ready.url} instead of ${input.url}`,
        {
          retryable: true,
          context: {
            expectedUrl: input.url,
            actualUrl: result.pageUrl ?? ready.url,
            pageIndex: input.pageIndex,
          },
        },
      );
    }
    return result;
  }

  /**
   * Closes the tab owned by `taskId` (or the active tab when omitted) and
   * returns its slot to the scheduler.
   */
  private async closeActiveTab(taskId?: string): Promise<void> {
    if (!shouldCloseTaskTab(this.activeTabTaskId, taskId)) {
      return;
    }

    const tabId = this.activeTabId;
    this.activeTabId = null;
    this.activeTabTaskId = null;
    if (tabId === null) {
      if (taskId === undefined) {
        await this.tabs.closeAllTaskTabs();
      }
      return;
    }

    this.scheduler.releaseTab();
    await this.tabs.closeTaskTab(tabId);
    await this.tabs.closeAllTaskTabs();
  }

  private async handleDesktopMessage(envelope: MessageEnvelope): Promise<void> {
    try {
      switch (envelope.type) {
        case 'social.capture.task':
        case 'social.capture.cancel':
        case 'social.capture.ack':
        case SOCIAL_CAPTURE_SESSION_REQUEST_ENVELOPE_TYPE:
          // Social capture is a separate domain: the social dispatcher owns
          // its task store, tabs and acknowledgements, while the collection
          // runtime below never sees these envelopes. A session request only
          // becomes pending here; the popup's click performs the permission
          // request and starts the arm.
          await this.social.handleEnvelope(envelope);
          break;
        case 'collect.task':
          await this.handleCollectTaskPayload(envelope.payload);
          break;
        case 'collect.quick.ack': {
          const parsed = QuickCollectAckPayloadSchema.safeParse(envelope.payload);
          if (parsed.success) {
            await this.quickAdd.handleAck(parsed.data);
            await this.publish();
          } else {
            console.error('[background] dropped collect.quick.ack with an invalid payload');
          }
          break;
        }
        case 'collect.session.ack': {
          const parsed = SessionCollectAckPayloadSchema.safeParse(envelope.payload);
          if (parsed.success) {
            const task = await this.sessionReplay.handleAck(parsed.data);
            if (task !== undefined && task.syncPaused !== true) {
              if (parsed.data.status === 'rejected' && parsed.data.errorCode === 'RATE_LIMITED') {
                // Capacity backoff: keep draining, but slower. Rate limits
                // never set syncPaused and never consume a batch's retry budget.
                this.sessionReplayRateLimited = true;
                this.sessionReplayRateLimitedAt = Date.now();
                this.sessionReplayBackoffMs = Math.min(
                  30_000,
                  Math.max(2_000, this.sessionReplayBackoffMs),
                );
                const jitter = Math.floor(Math.random() * 250);
                this.scheduleSessionReplay(this.sessionReplayBackoffMs + jitter);
              } else if (Date.now() - this.sessionReplayRateLimitedAt >= 5_000) {
                // An accepted ack may continue draining, but not while a
                // recent rate-limit backoff is still in force.
                this.scheduleSessionReplay(500);
              }
            }
            await this.publish();
          } else {
            console.error('[background] dropped collect.session.ack with an invalid payload');
          }
          break;
        }
        case 'collect.pause': {
          await this.handleCommandEnvelope('pause', recordOrEmpty(envelope.payload), {
            protocolVersion: 1,
            correlationId: envelope.correlationId,
          });
          break;
        }
        case 'collect.resume': {
          await this.handleCommandEnvelope('resume', recordOrEmpty(envelope.payload), {
            protocolVersion: 1,
            correlationId: envelope.correlationId,
          });
          break;
        }
        case 'collect.cancel': {
          await this.handleCommandEnvelope('cancel', recordOrEmpty(envelope.payload), {
            protocolVersion: 1,
            correlationId: envelope.correlationId,
          });
          break;
        }
        case 'collect.result.ack': {
          const parsed = CollectResultAckPayloadSchema.safeParse(envelope.payload);
          if (!parsed.success) {
            console.error('[background] dropped collect.result.ack with an invalid payload');
            return;
          }
          const resultId = `${parsed.data.taskId}:${parsed.data.pageIndex}:${parsed.data.chunkIndex}`;
          await this.results.markDelivered(resultId, parsed.data.processedAt);
          await this.resultBatches.acknowledgeByTaskPageChunk(
            parsed.data.taskId,
            parsed.data.pageIndex,
            parsed.data.chunkIndex,
            parsed.data.processedAt,
          );
          break;
        }
        case 'collect.result':
          // Results flow extension → desktop. Ingestion is driven by the
          // checkpointed runner, never by an inbound desktop message.
          console.warn('[background] ignored inbound collect.result; results are outbound-only');
          return;
        default:
          return;
      }

      await this.publish();
    } catch (error) {
      console.error(`[background] failed to handle ${envelope.type}`, error);
      this.connection = {
        status: this.connection.status,
        lastError: error instanceof Error ? error.message : String(error),
      };
      await this.publish();
    }
  }

  /** Shared acceptance path for legacy `collect.task` and v2 dispatch. */
  private async handleCollectTaskPayload(rawPayload: unknown): Promise<void> {
    const payload = CollectTaskPayloadSchema.safeParse(rawPayload);
    if (!payload.success) {
      console.error('[background] dropped collect.task with an invalid payload');
      return;
    }
    const raw = recordOrEmpty(rawPayload);
    const dispatchExecutionId = readStringField(raw, 'executionId');
    const legacyRerun = raw['rerun'] === true;
    const mode = payload.data.mode ?? (legacyRerun ? 'rerun' : undefined);
    const attemptId = payload.data.attemptId;
    const leaseMs = payload.data.leaseMs;
    if (leaseMs !== undefined) {
      this.taskLeaseMs.set(payload.data.taskId, leaseMs);
    }
    const rerun = mode === 'rerun' || legacyRerun;
    const clearAttention = raw['clearAttention'] === true || payload.data.clearAttention === true;
    if (clearAttention) {
      // A desktop retry is an explicit "the user handled the block"
      // signal, so the persisted captcha/403 pause (and its cooldown)
      // is cleared before the task is accepted.
      await this.pacing.clearRequiresUser(payload.data.platform);
    }
    const maxPages =
      typeof raw['maxPages'] === 'number' && Number.isInteger(raw['maxPages'])
        ? raw['maxPages']
        : undefined;
    const expectedAuthState = readAuthState(raw['expectedAuthState']);
    const existing = await this.store.get(payload.data.taskId);
    const gate = decideCollectTaskGate(
      await this.platformStatus.load(),
      payload.data.platform,
      existing,
      rerun,
    );
    const acceptInput = {
      ...payload.data,
      ...(dispatchExecutionId === undefined ? {} : { executionId: dispatchExecutionId }),
      ...(maxPages === undefined ? {} : { maxPages }),
      ...(expectedAuthState === undefined ? {} : { expectedAuthState }),
      ...(mode === undefined ? {} : { mode }),
      ...(attemptId === undefined ? {} : { attemptId }),
      ...(legacyRerun ? { rerun: true } : {}),
    };
    if (gate !== undefined) {
      // Persist a failed row (or stop an active one) so the popup and
      // desktop both see the rejection instead of a task that never
      // starts. A terminal rerun is reset first, then failed.
      const message = `the ${payload.data.platform} platform is disabled in the extension popup`;
      const failure = buildCollectionFailure(
        { code: PLATFORM_DISABLED_ERROR_CODE, message },
        {
          stage: 'platform_gate',
          platform: payload.data.platform,
          taskId: payload.data.taskId,
        },
      );
      if (gate === 'start-and-fail') {
        const rejected = await this.tasks.accept(acceptInput);
        const failed = await this.tasks.failOnce(
          rejected.taskId,
          message,
          PLATFORM_DISABLED_ERROR_CODE,
          failure,
        );
        if (failed?.changed === true) {
          this.announceTerminal(failed.task, 'failed');
        }
      } else if (gate === 'reject-rerun' && existing !== undefined) {
        // Never call accept with rerun here: it deletes the previous
        // run's persisted results. Settle the new request with a
        // failure envelope while leaving the stored task untouched.
        this.announceTerminal(
          {
            ...existing,
            status: 'failed',
            error: message,
            errorCode: PLATFORM_DISABLED_ERROR_CODE,
            failure,
            ...(attemptId === undefined ? {} : { attemptId }),
            updatedAt: new Date().toISOString(),
          },
          'failed',
          true,
        );
      } else if (gate === 'fail-active' && existing !== undefined) {
        const failed = await this.tasks.failOnce(
          existing.taskId,
          message,
          PLATFORM_DISABLED_ERROR_CODE,
          failure,
        );
        if (failed?.changed === true) {
          this.announceTerminal(failed.task, 'failed');
        }
      }
      await this.publish();
      return;
    }
    const accepted = await this.tasks.accept(acceptInput);
    if (accepted.status === 'completed' || accepted.status === 'failed') {
      // A duplicate collect.task for a finished task must settle the
      // gateway without re-collecting anything.
      this.announceTerminal(accepted, accepted.status, true);
      return;
    }
    if (
      shouldSendTaskEnvelope(accepted) &&
      this.messenger !== null &&
      existing !== undefined &&
      ((existing.status === 'running' && accepted.status === 'running') ||
        accepted.status === 'paused')
    ) {
      // Duplicate delivery of a task that is still running (or paused
      // with a non-resume mode) does not traverse publishTaskChange's
      // accepted branch; it must still re-acknowledge so the gateway's
      // accept timeout cannot fire. A paused task resumed to accepted or
      // a rerun running task already announced task.accepted via
      // publishTaskChange.
      this.messenger.taskAccepted({
        ...accepted,
        ...(attemptId === undefined ? {} : { attemptId }),
        acceptedAt: accepted.acceptedAt ?? accepted.updatedAt,
      });
    }
    await this.scheduler.kick();
  }

  /** Settles a v2 `result.batch.ack` and its legacy result mirror. */
  private async handleResultBatchAck(payload: ResultBatchAckPayload): Promise<void> {
    const outcome = await this.resultBatches.acknowledgeByBatchOrKey(
      payload.batchId,
      payload.idempotencyKey,
      payload.receivedAt,
    );
    const batch = outcome.batch;
    if (batch === undefined) {
      return;
    }
    await this.results.markDelivered(legacyResultIdForBatch(batch), payload.receivedAt);
  }

  /**
   * Records a v2 `result.batch.reject`. Retryable rejections stay pending for
   * a later replay; permanent ones settle both mirrors so replay cannot loop.
   */
  private async handleResultBatchReject(
    payload: ResultBatchRejectPayload,
    at: string,
  ): Promise<void> {
    const outcome = await this.resultBatches.reject(
      payload.batchId,
      { code: payload.code, message: payload.message, retryable: payload.retryable },
      at,
    );
    const batch = outcome.batch;
    if (batch === undefined || payload.retryable) {
      return;
    }
    await this.results.markDelivered(legacyResultIdForBatch(batch), at);
  }

  /**
   * Handles one desktop-managed v2 BusinessEnvelope. Command messages share
   * the v1 command handler and reply with v2 ACKs when negotiated; dispatch
   * converts into the legacy collect.task handler and result batch ACKs settle
   * both v2 and legacy delivery state.
   */
  private async handleDesktopExecutionMessage(envelope: BusinessEnvelope): Promise<void> {
    try {
      switch (envelope.messageType) {
        case 'task.pause':
          await this.handleCommandEnvelope('pause', recordOrEmpty(envelope.payload), {
            protocolVersion: 2,
            taskId: envelope.taskId,
            attemptId: envelope.attemptId,
            executionId: envelope.executionId,
          });
          return;
        case 'task.resume':
          await this.handleCommandEnvelope('resume', recordOrEmpty(envelope.payload), {
            protocolVersion: 2,
            taskId: envelope.taskId,
            attemptId: envelope.attemptId,
            executionId: envelope.executionId,
          });
          return;
        case 'task.cancel':
          await this.handleCommandEnvelope('cancel', recordOrEmpty(envelope.payload), {
            protocolVersion: 2,
            taskId: envelope.taskId,
            attemptId: envelope.attemptId,
            executionId: envelope.executionId,
          });
          return;
        case 'execution.command': {
          const payload = recordOrEmpty(envelope.payload);
          const commandType = readStringField(payload, 'type');
          if (commandType === 'pause' || commandType === 'resume' || commandType === 'cancel') {
            await this.handleCommandEnvelope(commandType, payload, {
              protocolVersion: 2,
              taskId: envelope.taskId,
              attemptId: envelope.attemptId,
              executionId: envelope.executionId,
            });
            return;
          }
          console.warn(
            '[background] ignored v2 execution.command with unsupported type',
            commandType,
          );
          return;
        }
        case 'task.dispatch':
        case 'execution.dispatch': {
          const dispatch = ExecutionDispatchPayloadSchema.safeParse(envelope.payload);
          if (!dispatch.success) {
            console.error(
              `[background] dropped v2 ${envelope.messageType} with an invalid payload`,
            );
            return;
          }
          await this.handleCollectTaskPayload(
            collectTaskPayloadFromDispatch(envelope, dispatch.data),
          );
          await this.publish();
          return;
        }
        case 'result.batch.ack': {
          const payload = ResultBatchAckPayloadSchema.safeParse(envelope.payload);
          if (!payload.success) {
            console.error('[background] dropped v2 result.batch.ack with an invalid payload');
            return;
          }
          await this.handleResultBatchAck(payload.data);
          await this.publish();
          return;
        }
        case 'result.batch.reject': {
          const payload = ResultBatchRejectPayloadSchema.safeParse(envelope.payload);
          if (!payload.success) {
            console.error('[background] dropped v2 result.batch.reject with an invalid payload');
            return;
          }
          await this.handleResultBatchReject(payload.data, envelope.timestamp);
          await this.publish();
          return;
        }
        default:
          console.warn(`[background] ignored v2 ${envelope.messageType}`);
          return;
      }
    } catch (error) {
      console.error(`[background] failed to handle v2 ${envelope.messageType}`, error);
      this.connection = {
        status: this.connection.status,
        lastError: error instanceof Error ? error.message : String(error),
      };
      await this.publish();
    }
  }

  /**
   * Applies one pause/resume/cancel command idempotently by payload commandId
   * and acknowledges it with task.<type>.ack (v1 or v2 depending on the
   * incoming protocol). A duplicate commandId replays the same ACK without
   * touching the task again.
   */
  private async handleCommandEnvelope(
    kind: 'pause' | 'resume' | 'cancel',
    payload: Record<string, unknown>,
    context: {
      protocolVersion: 1 | 2;
      correlationId?: string | undefined;
      taskId?: string | undefined;
      attemptId?: string | undefined;
      executionId?: string | undefined;
    },
  ): Promise<void> {
    const commandId = readStringField(payload, 'commandId');
    const taskId =
      readStringField(payload, 'taskId') ??
      (context.protocolVersion === 2 ? context.taskId : context.correlationId);
    const ackType =
      kind === 'pause'
        ? 'task.pause.ack'
        : kind === 'resume'
          ? 'task.resume.ack'
          : 'task.cancel.ack';
    const attemptId = context.attemptId ?? readStringField(payload, 'attemptId');
    const executionId = context.executionId ?? readStringField(payload, 'executionId');
    const ackContext = {
      protocolVersion: context.protocolVersion,
      ...(taskId === undefined ? {} : { taskId }),
      ...(attemptId === undefined ? {} : { attemptId }),
      ...(executionId === undefined ? {} : { executionId }),
    };
    if (commandId !== undefined) {
      const cached = this.commandAcks.get(commandId);
      if (cached !== undefined) {
        this.messenger?.commandAck(ackType, cached, ackContext);
        return;
      }
    }
    const finish = (ack: CommandAckPayload): void => {
      if (commandId !== undefined) {
        this.rememberCommandAck(commandId, ack);
      }
      this.messenger?.commandAck(ackType, ack, ackContext);
    };
    if (taskId === undefined) {
      if (commandId === undefined) {
        return;
      }
      finish({
        commandId,
        commandType: kind,
        status: 'rejected',
        ackedAt: new Date().toISOString(),
        errorCode: 'INVALID_COMMAND',
        errorMessage: 'taskId is required',
      });
      return;
    }
    try {
      let applied = false;
      switch (kind) {
        case 'pause':
          applied = (await this.tasks.pause(taskId)) !== undefined;
          break;
        case 'resume': {
          const existing = await this.store.get(taskId);
          if (
            existing !== undefined &&
            (existing.status === 'completed' || existing.status === 'failed')
          ) {
            // The desktop may re-ask to resume after its ingestion recovery
            // settle path fired for a task that already finished. Re-emit
            // the persisted terminal state so its gateway promise settles;
            // local/scheduled/quick/session tasks stay out of the desktop
            // protocol entirely.
            if (shouldReplayTerminalTask(existing)) {
              this.announceTerminal(existing, existing.status, true);
            }
            applied = true;
            break;
          }
          // Any desktop-supplied checkpoint is deliberately ignored: the
          // extension commits a checkpoint before/after every page, so its
          // stored cursor is authoritative and newer than the desktop's copy.
          applied = (await this.tasks.resume(taskId, { execute: false })) !== undefined;
          if (applied) {
            await this.scheduler.kick();
          }
          break;
        }
        case 'cancel':
          applied = (await this.tasks.cancel(taskId)) !== undefined;
          await this.closeActiveTab(taskId);
          break;
      }
      if (commandId === undefined) {
        return;
      }
      finish(
        applied
          ? {
              commandId,
              commandType: kind,
              status: 'accepted',
              ackedAt: new Date().toISOString(),
            }
          : {
              commandId,
              commandType: kind,
              status: 'rejected',
              ackedAt: new Date().toISOString(),
              errorCode: 'COMMAND_REJECTED',
              errorMessage: `Task cannot be ${kind === 'cancel' ? 'cancelled' : `${kind}d`}`,
            },
      );
    } catch (error) {
      if (commandId === undefined) {
        throw error;
      }
      finish({
        commandId,
        commandType: kind,
        status: 'rejected',
        ackedAt: new Date().toISOString(),
        errorCode: 'COMMAND_FAILED',
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private rememberCommandAck(commandId: string, ack: CommandAckPayload): void {
    this.commandAcks.delete(commandId);
    this.commandAcks.set(commandId, ack);
    while (this.commandAcks.size > 200) {
      const oldest = this.commandAcks.keys().next();
      if (oldest.done === true) {
        break;
      }
      this.commandAcks.delete(oldest.value);
    }
  }

  /**
   * Terminal handoff for the collection runner (Tasks 2.3/2.4).
   *
   * Completion is persisted before the envelope is sent, and a repeated call
   * for an already-completed task is a no-op so retries cannot emit duplicates.
   */
  async completeTask(taskId: string): Promise<void> {
    await this.start();
    const outcome = await this.tasks.completeOnce(taskId);
    if (outcome === undefined || !outcome.changed) {
      return;
    }

    if (shouldSendTaskEnvelope(outcome.task)) {
      this.announceTerminal(outcome.task, 'completed');
    }
    await this.publish();
  }

  /** Persists a failure and sends `task.failed` with the error code/message. */
  async failTask(
    taskId: string,
    error: string,
    errorCode?: string,
    failure?: CollectionFailure,
  ): Promise<void> {
    await this.start();
    const outcome = await this.tasks.failOnce(taskId, error, errorCode, failure);
    if (outcome === undefined || !outcome.changed) {
      return;
    }

    if (shouldSendTaskEnvelope(outcome.task)) {
      this.announceTerminal(outcome.task, 'failed');
    }
    await this.publish();
  }

  /**
   * Runs one scheduler tick: reminders first, then at most one automatic task.
   *
   * A due automatic schedule is left untouched while another task owns the
   * scheduler, so the next tick retries it instead of racing the active tab.
   */
  tickSchedules(): Promise<void> {
    // Alarms, startup and the options page can all request a tick; serialize
    // them so reminders are not recorded (and advanced) twice.
    const run = this.tickQueue.then(
      () => this.runScheduleTick(),
      () => this.runScheduleTick(),
    );
    this.tickQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async runScheduleTick(): Promise<void> {
    await this.start();
    await this.scheduleRunner.tick();
  }

  /** Recomputes the persistent reminder badge after save/remove/ack. */
  private async refreshReminders(): Promise<void> {
    const pending = await this.schedules.pendingReminders();
    await this.updateReminderBadge(pending.length);
  }

  private async updateReminderBadge(count: number): Promise<void> {
    try {
      await browser.action.setBadgeText({
        text: count <= 0 ? '' : count > 99 ? '99+' : String(count),
      });
      // Reset the color when the badge is cleared so the next reminder does
      // not inherit an arbitrary color left by another feature.
      await browser.action.setBadgeBackgroundColor({
        color: count <= 0 ? '#71717a' : '#f59e0b',
      });
    } catch (error) {
      console.warn('[background] failed to update the reminder badge', error);
    }
  }

  /**
   * Writes a terminal task result back to its schedule.
   *
   * The runner maps auth mismatches and pre-request pacing failures to
   * `skipped`; genuine extraction failures remain `failed`.
   */
  private recordScheduleOutcome(task: TaskRecord): void {
    void this.scheduleRunner
      .recordOutcome(task)
      .then((changed) => {
        if (changed) {
          void this.publish();
        }
      })
      .catch((error: unknown) => {
        console.error('[background] failed to record the schedule outcome', error);
      });
  }

  private async forwardToOverlay(envelope: MessageEnvelope): Promise<void> {
    for (const tabId of this.tabs.ownedTabIds()) {
      try {
        await browser.tabs.sendMessage(tabId, { type: 'pi.overlay', envelope });
      } catch {
        // The tab may have navigated away or been closed by the user.
      }
    }
  }

  /** Fire-and-forget: the desktop acknowledges by revealing its window. */
  private sendDesktopFocus(): void {
    const client = this.channelClient;
    if (client === null || !client.isReady) {
      return;
    }
    const id = crypto.randomUUID();
    client.send({
      id,
      version: '1',
      type: DESKTOP_FOCUS_ENVELOPE_TYPE,
      timestamp: new Date().toISOString(),
      source: 'extension',
      target: 'desktop',
      correlationId: id,
      payload: {},
    });
  }

  async handleQuickAddClick(
    info: {
      menuItemId: string | number;
      tabId?: number;
      linkUrl?: string;
      frameId?: number;
    },
    tab:
      | { id?: number | undefined; url?: string | undefined; title?: string | undefined }
      | undefined,
  ): Promise<void> {
    await this.start();
    if (String(info.menuItemId) !== QUICK_ADD_MENU_ID) {
      return;
    }
    const tabId = tab?.id ?? info.tabId;
    if (tabId === undefined || tabId < 0) {
      return;
    }
    const cached = info.linkUrl === undefined ? await this.readQuickTarget(tabId) : undefined;
    await this.quickAdd.add({
      tabId,
      documentUrl: tab?.url ?? '',
      ...(tab?.title === undefined ? {} : { pageTitle: tab.title }),
      ...(info.linkUrl === undefined ? {} : { linkUrl: info.linkUrl }),
      ...(cached === undefined ? {} : { cached }),
    });
  }

  private async readQuickTarget(tabId: number): Promise<CachedTarget | undefined> {
    try {
      const response = (await browser.tabs.sendMessage(tabId, {
        type: QUICK_TARGET_MESSAGE,
      })) as
        | {
            target?: { url?: unknown; capturedAt?: unknown; title?: unknown } | null;
          }
        | undefined;
      const url = response?.target?.url;
      const capturedAt = response?.target?.capturedAt;
      const title = response?.target?.title;
      return typeof url === 'string' && typeof capturedAt === 'number'
        ? {
            url,
            capturedAt,
            ...(typeof title === 'string' && title.length > 0 ? { title } : {}),
          }
        : undefined;
    } catch {
      return undefined;
    }
  }

  private async toast(
    tabId: number,
    message: string,
    tone: 'success' | 'error' = 'success',
  ): Promise<void> {
    // Keep the last failure somewhere durable: the in-page toast is transient
    // and a closed tab would otherwise erase the only clue.
    if (tone === 'error') {
      console.warn('[quick-add] failed:', message);
      void browser.storage.local.set({
        quickAddLastError: { message, at: new Date().toISOString() },
      });
    } else {
      void browser.storage.local.remove('quickAddLastError');
    }
    try {
      await browser.tabs.sendMessage(tabId, { type: QUICK_TOAST_MESSAGE, message, tone });
    } catch {
      // The tab may have navigated or closed; the Quick Add row is already safe.
    }
  }

  private async readQuickAddLastError(): Promise<{ message: string; at: string } | null> {
    const stored = (await browser.storage.local.get('quickAddLastError'))['quickAddLastError'];
    if (typeof stored !== 'object' || stored === null) {
      return null;
    }
    const record = stored as Record<string, unknown>;
    return typeof record['message'] === 'string' && typeof record['at'] === 'string'
      ? { message: record['message'], at: record['at'] }
      : null;
  }

  private async snapshot(): Promise<ExtensionState> {
    const tasks = await this.store.list();
    tasks.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
    const activeTask =
      tasks.find(
        (task) => task.kind !== 'session' && task.kind !== 'quick' && task.status === 'running',
      ) ??
      tasks.find(
        (task) => task.kind !== 'session' && task.kind !== 'quick' && task.status === 'accepted',
      ) ??
      tasks.find(
        (task) => task.kind !== 'session' && task.kind !== 'quick' && task.status === 'paused',
      ) ??
      null;
    const activeSession =
      tasks.find((task) => task.kind === 'session' && task.status === 'running') ?? null;
    const lastFailed = tasks.find((task) => task.status === 'failed');
    const lastErrorCode =
      lastFailed === undefined
        ? (this.connection.lastErrorCode ?? null)
        : (lastFailed.errorCode ?? null);
    const schedules = await this.schedules.list();
    const dueReminders = await this.schedules.pendingReminders();
    const pacing = await this.pacing.list();
    const platformStatuses = await this.platformStatus.load();

    return {
      connection: this.connection.status,
      connectionError: this.connection.lastError ?? null,
      extensionId: browser.runtime.id,
      tasks,
      activeTask,
      resultCount: await this.results.count(),
      unsyncedQuickCount: tasks.filter(
        (task) => task.kind === 'quick' && task.syncedAt === undefined,
      ).length,
      quickAddLastError: await this.readQuickAddLastError(),
      lastErrorCode,
      schedules,
      dueReminderCount: dueReminders.length,
      pacing,
      activeSession,
      platformStatuses,
    };
  }

  /**
   * Persists one page-level login report. The URL is validated by the parser
   * and deliberately never stored: the table only keeps the observed state.
   */
  async handlePlatformStatusReport(report: PlatformStatusReportMessage): Promise<InternalResponse> {
    await this.start();
    await this.platformStatus.recordReport(report.platform, report.login, new Date().toISOString());
    await this.publish();
    return { ok: true, state: await this.snapshot() };
  }

  private async publish(): Promise<void> {
    if (!this.initialized) {
      return;
    }
    broadcastState(await this.snapshot());
  }
}

/**
 * Explains why the desktop window cannot be focused yet. The channel is only
 * ready after pairing, so "desktop offline" is a misleading catch-all.
 */
function openDesktopHint(status: ConnectionStatus): string {
  switch (status) {
    case 'pairing':
      return '桌面应用正在等待配对确认，请切换到桌面应用并点击“允许”。';
    case 'unauthorized':
      return '授权已失效，请点击“重新授权”并在桌面应用中允许此扩展。';
    case 'connecting':
      return '正在连接桌面应用，请稍候重试。';
    case 'desktop-offline':
      return '桌面应用未运行，请先启动OpenScout桌面应用。';
    case 'disconnected':
      return '与桌面应用的连接已断开，请重新连接。';
    case 'connected':
      return '桌面应用尚未就绪，请稍候重试。';
  }
}

/** Stable code the popup/overlay can translate without parsing Chinese text. */
function openDesktopCode(status: ConnectionStatus): string {
  switch (status) {
    case 'pairing':
      return 'DESKTOP_PAIRING';
    case 'unauthorized':
      return 'DESKTOP_UNAUTHORIZED';
    case 'connecting':
      return 'DESKTOP_CONNECTING';
    case 'desktop-offline':
      return 'DESKTOP_OFFLINE';
    case 'disconnected':
      return 'DESKTOP_DISCONNECTED';
    case 'connected':
      return 'DESKTOP_NOT_READY';
  }
}

/** Local scheduled tasks never produce desktop task/result envelopes. */
export function shouldSendTaskEnvelope(task: Pick<TaskRecord, 'localOnly'>): boolean {
  return task.localOnly !== true;
}

/**
 * Collection-task acceptance gate.
 *
 * Only catalog platforms can be gated; an unknown payload is left to contract
 * validation instead of being rejected for the wrong reason.
 */
export function shouldRejectCollectionTask(
  statuses: PlatformStatusTable,
  platform: string,
): boolean {
  return isPlatformId(platform) && !isPlatformEnabled(statuses, platform);
}

/**
 * What a disabled platform does to an incoming `collect.task`.
 *
 * - `start-and-fail`: create a fresh row and fail it, so the desktop gets an
 *   acknowledgement without a scheduler slot.
 * - `reject-rerun`: refuse a terminal rerun before `accept`; resetting it
 *   would delete the prior task's persisted results.
 * - `fail-active`: stop an accepted/running duplicate without touching a
 *   terminal task.
 * - `ignore`: a duplicate delivery of a terminal task without `rerun` never
 *   restarts and never re-emits a failure.
 */
export type CollectTaskGateDecision = 'start-and-fail' | 'reject-rerun' | 'fail-active' | 'ignore';

export function decideCollectTaskGate(
  statuses: PlatformStatusTable,
  platform: string,
  existing: Pick<TaskRecord, 'status'> | undefined,
  rerun: boolean,
): CollectTaskGateDecision | undefined {
  if (!shouldRejectCollectionTask(statuses, platform)) {
    return undefined;
  }
  if (existing === undefined) {
    return 'start-and-fail';
  }
  if (TERMINAL_TASK_STATUSES.has(existing.status)) {
    return rerun ? 'reject-rerun' : 'ignore';
  }
  if (existing.status === 'accepted' || existing.status === 'running') {
    return 'fail-active';
  }
  return 'ignore';
}

/**
 * Terminal replay must skip local plans and quick/session pseudo tasks.
 *
 * Sessions never emit `task.completed`: their desktop task is settled by the
 * `collect.session` done marker, so a generic terminal envelope would announce
 * an id whose lifecycle the desktop owns differently.
 */
export function shouldReplayTerminalTask(task: TaskRecord): boolean {
  return task.kind !== 'quick' && task.kind !== 'session' && shouldSendTaskEnvelope(task);
}

/** Persisted chunks are desktop-addressed unless local, quick, session or cancelled. */
export function shouldReplayResults(task: TaskRecord): boolean {
  return (
    task.kind !== 'quick' &&
    task.kind !== 'session' &&
    task.status !== 'cancelled' &&
    shouldSendTaskEnvelope(task)
  );
}

type SessionConnection = Pick<ChannelClientStatus, 'status' | 'featuresSeen' | 'features'>;

/**
 * Session envelopes require a positive capability handshake: connected, a
 * ready frame seen, and `collect.session` advertised. Unknown capability is
 * not permission; IndexedDB holds the batches until the next capable ready.
 */
export function canSendSessionEnvelopes(connection: SessionConnection): boolean {
  return (
    connection.status === 'connected' &&
    connection.featuresSeen === true &&
    connection.features?.includes(SESSION_CAPTURE_FEATURE) === true
  );
}

/** Sends only through the positive-capability gate; returns whether it sent. */
export function deliverSessionPayload(
  connection: SessionConnection,
  send: (payload: SessionCollectPayload) => void,
  payload: SessionCollectPayload,
): boolean {
  if (!canSendSessionEnvelopes(connection)) {
    return false;
  }
  send(payload);
  return true;
}

/**
 * Scheduled tabs stay in the background; manual tasks keep the historical
 * foreground behavior.
 */
export function collectionTabPolicy(
  scheduleId: string | undefined,
  action?: string,
): {
  active: boolean;
  focus: boolean;
} {
  // Reviews are a long, low-priority background job. Even a manual review run
  // must not take focus from the user or compete with product collection.
  if (action === 'reviews') {
    return { active: false, focus: false };
  }
  return scheduleId === undefined ? { active: true, focus: true } : { active: false, focus: false };
}

/**
 * Maps an extraction error to the stable code `PacingService` understands.
 *
 * Adapters report captcha/access-denied pages as a generic
 * `EXTRACTION_FAILED` with `context.reason`; passing that code straight to
 * pacing would never set `requiresUser`. Explicit pacing codes still win, and
 * a recognized reason overrides only the generic extraction code.
 */
export function pacingFailureCode(error: unknown): string {
  if (typeof error !== 'object' || error === null) {
    return '';
  }
  const record = error as Record<string, unknown>;
  const code = typeof record['code'] === 'string' ? record['code'] : '';
  if (code === 'CAPTCHA' || code === 'FORBIDDEN' || code === 'RATE_LIMITED' || code === 'BLOCKED') {
    return code;
  }

  const context = record['context'];
  const reason =
    typeof context === 'object' && context !== null
      ? (context as Record<string, unknown>)['reason']
      : undefined;
  if (reason === 'captcha' || reason === 'challenge') {
    return 'CAPTCHA';
  }
  if (reason === 'access_denied' || reason === 'forbidden') {
    return 'FORBIDDEN';
  }
  if (reason === 'rate_limited' || reason === 'too_many_requests') {
    return 'RATE_LIMITED';
  }
  return code;
}

function readAuthState(value: unknown): AuthState | undefined {
  return value === 'authenticated' || value === 'anonymous' || value === 'unknown'
    ? value
    : undefined;
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordOrEmpty(value: unknown): Record<string, unknown> {
  return isRecordValue(value) ? value : {};
}

function readStringField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function readTaskId(envelope: MessageEnvelope): string | undefined {
  const payload = envelope.payload;
  if (typeof payload === 'object' && payload !== null) {
    const taskId = (payload as Record<string, unknown>)['taskId'];
    if (typeof taskId === 'string' && taskId.length > 0) {
      return taskId;
    }
  }
  return envelope.correlationId;
}

const COLLECT_ACTION_ALIASES: Readonly<Record<string, string>> = {
  search: 'search',
  search_products: 'search',
  category_products: 'search',
  listing_detail: 'listing_detail',
  product_detail: 'listing_detail',
  refresh_listings: 'listing_detail',
  listing: 'listing_detail',
  seller_detail: 'seller_detail',
  shop_products: 'seller_detail',
  seller: 'seller_detail',
  reviews: 'reviews',
  product_reviews: 'reviews',
  review: 'reviews',
};

function isCollectAction(value: string): boolean {
  return (
    value === 'search' ||
    value === 'listing_detail' ||
    value === 'seller_detail' ||
    value === 'reviews'
  );
}

/**
 * Maps a v2 collectorType (optionally platform/task prefixed, e.g.
 * `etsy.search` or `collection.search_products`) to a legacy CollectAction.
 * Unknown collector types pass through unchanged so the shared collect.task
 * validator rejects them with the normal invalid-payload path.
 */
function mapCollectorTypeToAction(collectorType: string): string {
  const value = collectorType.trim();
  if (isCollectAction(value)) {
    return value;
  }
  const segments = value
    .toLowerCase()
    .split(/[.:/>\s]+/)
    .filter((segment) => segment.length > 0);
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment === undefined) {
      continue;
    }
    const mapped = COLLECT_ACTION_ALIASES[segment];
    if (mapped !== undefined) {
      return mapped;
    }
    if (isCollectAction(segment)) {
      return segment;
    }
  }
  return value;
}

function copyPresent(target: Record<string, unknown>, key: string, value: unknown): void {
  if (value !== undefined) {
    target[key] = value;
  }
}

/**
 * Builds the legacy `collect.task` payload for a v2 dispatch so v2 and v1
 * share the exact acceptance, gating and scheduling path.
 */
function collectTaskPayloadFromDispatch(
  envelope: BusinessEnvelope,
  dispatch: ExecutionDispatchPayload,
): Record<string, unknown> {
  const input = dispatch.input;
  const config = dispatch.config;
  const rawPayload = recordOrEmpty(envelope.payload);
  const inputAction = readStringField(input, 'action');
  const action = mapCollectorTypeToAction(dispatch.action ?? inputAction ?? dispatch.collectorType);
  const payload: Record<string, unknown> = {
    taskId: envelope.taskId,
    platform: dispatch.platform,
    action,
    attemptId: envelope.attemptId,
  };
  copyPresent(payload, 'url', input['url'] ?? input['shopUrl'] ?? input['categoryUrl']);
  copyPresent(payload, 'query', input['query'] ?? input['keyword']);
  copyPresent(payload, 'marketId', input['marketId']);
  copyPresent(payload, 'expectedCurrency', input['expectedCurrency'] ?? config['expectedCurrency']);
  copyPresent(payload, 'maxItems', input['maxItems'] ?? config['maxItems']);
  copyPresent(payload, 'maxPages', input['maxPages'] ?? config['maxPages']);
  copyPresent(
    payload,
    'expectedAuthState',
    input['expectedAuthState'] ?? config['expectedAuthState'],
  );
  copyPresent(payload, 'mode', config['mode']);
  copyPresent(payload, 'leaseMs', dispatch.leaseMs ?? config['leaseMs']);
  if (envelope.executionId.length > 0) {
    payload['executionId'] = envelope.executionId;
  }
  const resumeCheckpoint =
    typeof dispatch.resume?.checkpoint === 'string' ? dispatch.resume.checkpoint : undefined;
  copyPresent(payload, 'checkpoint', resumeCheckpoint ?? config['checkpoint']);
  if (
    config['clearAttention'] === true ||
    input['clearAttention'] === true ||
    rawPayload['clearAttention'] === true
  ) {
    payload['clearAttention'] = true;
  }
  return payload;
}

function legacyResultIdForBatch(batch: ResultBatchRecord): string {
  return (
    batch.legacyResultId ??
    `${batch.taskId}:${normalizeChunkIndex(batch.pageIndex)}:${normalizeChunkIndex(batch.chunkIndex)}`
  );
}

export default defineBackground(() => {
  const runtime = new ExtensionRuntime();

  // Chrome drops context menus when the extension is reloaded or toggled, and
  // those transitions fire neither onInstalled nor onStartup. Re-assert the
  // item on every worker boot so the menu is always available.
  ensureQuickAddMenu();

  browser.runtime.onInstalled.addListener(createQuickAddMenu);
  browser.runtime.onStartup.addListener(createQuickAddMenu);
  browser.contextMenus.onClicked.addListener((info, tab) => {
    void runtime.handleQuickAddClick(info, tab);
  });
  // No new permission: `tabs.onRemoved` only reports ids the extension can
  // already see. A closed capture tab is the definitive interruption signal.
  browser.tabs.onRemoved.addListener((tabId) => {
    void runtime.handleTabClosed(tabId);
  });

  void browser.alarms.create('quick-add-replay', { periodInMinutes: 1 });
  void browser.alarms.create('session-replay', { periodInMinutes: 0.5 });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === 'quick-add-replay') {
      void runtime.replayQuickAdds();
    }
    if (alarm.name === 'session-replay') {
      // Fallback drain for a suspended timer; the method no-ops unless the
      // desktop is connected with `collect.session`.
      runtime.scheduleSessionReplay(0);
    }
    if (alarm.name === 'schedule-tick') {
      void runtime.tickSchedules();
    }
  });

  // Social content messages are plain runtime objects, so they need their own
  // listener; returning undefined for everything else keeps request routing
  // and state broadcasts untouched.
  browser.runtime.onMessage.addListener((message, sender) => {
    const statusReport = parsePlatformStatusReport(message);
    if (statusReport !== undefined) {
      return runtime.handlePlatformStatusReport(statusReport);
    }
    if (!isSocialRuntimeMessage(message)) {
      return undefined;
    }
    return runtime.handleSocialRuntimeMessage(message, sender);
  });

  onInternalRequest((request, sender) => runtime.handleRequest(request, sender));

  void runtime.start().catch((error: unknown) => {
    console.error('[background] failed to start', error);
  });
});
