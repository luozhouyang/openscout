import type { AuthState, CollectAction, CollectPlatform } from '@product-scout/contracts';

import type { TaskRecord } from '../../host/storage/db.ts';

import type { CollectionSchedule } from './schedule.ts';
import { isScheduleUrlAllowed } from './schedule-service.ts';

export interface ScheduleRunnerSchedules {
  due(now?: Date): Promise<CollectionSchedule[]>;
  pendingReminders(): Promise<CollectionSchedule[]>;
  recordReminder(id: string): Promise<void>;
  beginRun(id: string, taskId: string): Promise<boolean>;
  skipRun(id: string, reason: string): Promise<void>;
  recordOutcome(
    id: string,
    status: 'completed' | 'failed' | 'skipped',
    error?: string,
  ): Promise<void>;
}

export interface ScheduleRunnerScheduler {
  readonly idle: boolean;
  kick(): Promise<unknown>;
}

export interface ScheduleAcceptInput {
  taskId: string;
  scheduleId: string;
  localOnly: boolean;
  name: string;
  platform: CollectPlatform;
  action: CollectAction;
  query?: string;
  url: string;
  maxItems?: number;
  maxPages?: number;
  expectedAuthState?: AuthState;
}

export interface ScheduleRunnerDispatcher {
  accept(input: ScheduleAcceptInput): Promise<unknown>;
}

export interface ScheduleRunnerPacing {
  isBlocked(platform: string): Promise<string | undefined>;
}

export interface ScheduleRunnerOptions {
  schedules: ScheduleRunnerSchedules;
  scheduler: ScheduleRunnerScheduler;
  dispatcher: ScheduleRunnerDispatcher;
  pacing: ScheduleRunnerPacing;
  /** Capture gate from the popup platform status list; absent means enabled. */
  isPlatformEnabled?: (platform: CollectPlatform) => Promise<boolean>;
  isUrlAllowed?: (platform: string, url: string) => boolean;
  createTaskId?: (schedule: CollectionSchedule) => string;
  onReminderCount?: (count: number) => void | Promise<void>;
  onStateChanged?: () => void | Promise<void>;
  onError?: (message: string, error: unknown) => void;
}

export interface ScheduleOutcome {
  status: 'completed' | 'failed' | 'skipped';
  error?: string;
}

/**
 * Failures that mean "this window could not run" rather than "collection
 * broke". Pacing and auth checks fail before a request is made, so recording
 * them as failed would show a daily error for an intentionally skipped plan.
 */
const SKIPPED_FAILURE_CODES: ReadonlySet<string> = new Set([
  'AUTH_STATE_MISMATCH',
  'CAPTCHA',
  'RATE_LIMITED',
  'FORBIDDEN',
  'PLATFORM_DISABLED',
]);

/** Maps a terminal task to the schedule outcome it should persist. */
export function scheduleOutcomeForTask(
  task: Pick<TaskRecord, 'scheduleId' | 'status' | 'error' | 'errorCode'>,
): ScheduleOutcome | undefined {
  if (task.scheduleId === undefined) {
    return undefined;
  }
  if (task.status === 'completed') {
    return { status: 'completed' };
  }
  if (task.status === 'cancelled') {
    return { status: 'skipped', error: 'CANCELLED' };
  }
  if (task.status !== 'failed') {
    return undefined;
  }
  if (task.errorCode !== undefined && SKIPPED_FAILURE_CODES.has(task.errorCode)) {
    return { status: 'skipped', error: task.errorCode };
  }
  return {
    status: 'failed',
    ...(task.error === undefined ? {} : { error: task.error }),
  };
}

/**
 * Testable schedule dispatch and outcome wiring used by the background worker.
 *
 * It owns the ordering rules (reminders before automatic runs, one active
 * scheduler, beginRun before accept) without depending on Chrome APIs.
 */
export class ScheduleRunner {
  private readonly schedules: ScheduleRunnerSchedules;
  private readonly scheduler: ScheduleRunnerScheduler;
  private readonly dispatcher: ScheduleRunnerDispatcher;
  private readonly pacing: ScheduleRunnerPacing;
  private readonly isPlatformEnabled: (platform: CollectPlatform) => Promise<boolean>;
  private readonly isUrlAllowed: (platform: string, url: string) => boolean;
  private readonly createTaskId: (schedule: CollectionSchedule) => string;
  private readonly onReminderCount: ((count: number) => void | Promise<void>) | undefined;
  private readonly onStateChanged: (() => void | Promise<void>) | undefined;
  private readonly onError: ((message: string, error: unknown) => void) | undefined;

  constructor(options: ScheduleRunnerOptions) {
    this.schedules = options.schedules;
    this.scheduler = options.scheduler;
    this.dispatcher = options.dispatcher;
    this.pacing = options.pacing;
    this.isPlatformEnabled = options.isPlatformEnabled ?? (async () => true);
    this.isUrlAllowed = options.isUrlAllowed ?? isScheduleUrlAllowed;
    this.createTaskId = options.createTaskId ?? (() => `schedule-run:${crypto.randomUUID()}`);
    this.onReminderCount = options.onReminderCount;
    this.onStateChanged = options.onStateChanged;
    this.onError = options.onError;
  }

  /**
   * Processes one tick: remind every due reminder first, then at most one
   * automatic run. The cadence is not advanced for an automatic plan when the
   * scheduler is busy, so the next tick retries the same window.
   */
  async tick(): Promise<void> {
    const due = await this.schedules.due();

    for (const reminder of due.filter((schedule) => schedule.mode === 'remind')) {
      await this.schedules.recordReminder(reminder.id);
    }

    const pending = await this.schedules.pendingReminders();
    await this.onReminderCount?.(pending.length);

    const auto = due.find((schedule) => schedule.mode === 'auto');
    if (auto === undefined || !this.scheduler.idle) {
      if (due.length > 0 || pending.length > 0) {
        await this.onStateChanged?.();
      }
      return;
    }

    try {
      await this.run(auto);
    } catch (error) {
      this.onError?.('[background] failed to start a scheduled collection', error);
    }
    await this.onStateChanged?.();
  }

  /** Dispatches one schedule through the normal task pipeline. */
  async run(schedule: CollectionSchedule): Promise<boolean> {
    if (!this.scheduler.idle) {
      return false;
    }
    if (
      schedule.sync === 'desktop' &&
      (schedule.researchTaskId === undefined || schedule.researchTaskId.length === 0)
    ) {
      await this.schedules.skipRun(schedule.id, 'INVALID_SYNC_TARGET');
      return false;
    }
    if (!this.isUrlAllowed(schedule.platform, schedule.url)) {
      await this.schedules.skipRun(schedule.id, 'INVALID_URL');
      return false;
    }

    const blocked = await this.pacing.isBlocked(schedule.platform);
    if (blocked !== undefined) {
      await this.schedules.skipRun(schedule.id, blocked);
      return false;
    }
    if (!(await this.isPlatformEnabled(schedule.platform))) {
      // Skip before beginRun/accept: no scheduler slot, task row or tab is
      // created for a disabled platform.
      await this.schedules.skipRun(schedule.id, 'PLATFORM_DISABLED');
      return false;
    }

    const localOnly = schedule.sync === 'local';
    const taskId = localOnly
      ? this.createTaskId(schedule)
      : String(schedule.researchTaskId) + '::' + schedule.platform;
    if (!(await this.schedules.beginRun(schedule.id, taskId))) {
      return false;
    }

    try {
      await this.dispatcher.accept({
        taskId,
        scheduleId: schedule.id,
        localOnly,
        name: schedule.name,
        platform: schedule.platform,
        action: schedule.action,
        ...(schedule.query === undefined ? {} : { query: schedule.query }),
        url: schedule.url,
        ...(schedule.maxItems === undefined ? {} : { maxItems: schedule.maxItems }),
        ...(schedule.maxPages === undefined ? {} : { maxPages: schedule.maxPages }),
        ...(schedule.expectedAuthState === undefined
          ? {}
          : { expectedAuthState: schedule.expectedAuthState }),
      });
    } catch (error) {
      await this.schedules.recordOutcome(
        schedule.id,
        'failed',
        error instanceof Error ? error.message : String(error),
      );
      throw error;
    }

    await this.scheduler.kick();
    return true;
  }

  /** Persists the terminal outcome for a scheduled task. */
  async recordOutcome(
    task: Pick<TaskRecord, 'scheduleId' | 'status' | 'error' | 'errorCode'>,
  ): Promise<boolean> {
    const outcome = scheduleOutcomeForTask(task);
    if (outcome === undefined || task.scheduleId === undefined) {
      return false;
    }
    await this.schedules.recordOutcome(task.scheduleId, outcome.status, outcome.error);
    return true;
  }
}
