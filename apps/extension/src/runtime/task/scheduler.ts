import { browser } from 'wxt/browser';

import type { TaskRecord } from '../../host/storage/db.ts';
import type { TaskStore } from '../../host/storage/task-store.ts';

export const TASK_RECOVERY_ALARM = 'task-recovery';
export const CHANNEL_RECONNECT_ALARM = 'channel-reconnect';

/** Chrome enforces a 30 second minimum for MV3 alarm periods. */
export const TASK_RECOVERY_PERIOD_MINUTES = 1;
export const CHANNEL_RECONNECT_PERIOD_MINUTES = 0.5;

/** Structural subset of `browser.alarms`, injectable in unit tests. */
export interface AlarmApi {
  create(name: string, alarmInfo: { periodInMinutes: number }): void;
  clear(name: string): void;
  onAlarm: {
    addListener(listener: (alarm: { name?: string }) => void): void;
    removeListener(listener: (alarm: { name?: string }) => void): void;
  };
}

export interface SchedulerOptions {
  store: TaskStore;
  /** Starts one task. Rejections are reported through `onTaskError`. */
  startTask?: (task: TaskRecord) => Promise<void> | void;
  onTaskError?: (task: TaskRecord, error: unknown) => void;
  onRecovery?: () => Promise<void> | void;
  onChannelReconnect?: () => Promise<void> | void;
  alarms?: AlarmApi;
  now?: () => string;
  /**
   * Maximum number of collection tabs allowed across the browser. Defaults to
   * one: collection reuses a single tab so the user's browsing is undisturbed.
   */
  maxTabs?: number;
}

function defaultAlarmApi(): AlarmApi {
  return browser.alarms as unknown as AlarmApi;
}

/**
 * Persisted task queue with single-task concurrency.
 *
 * The queue itself lives in IndexedDB (`TaskStore.nextAccepted`); this class
 * only tracks which task currently owns the browser. Background execution is
 * driven by the `task-recovery` alarm so a suspended MV3 worker resumes work.
 */
export class Scheduler {
  private readonly store: TaskStore;
  private readonly startTask: ((task: TaskRecord) => Promise<void> | void) | undefined;
  private readonly onTaskError: ((task: TaskRecord, error: unknown) => void) | undefined;
  private readonly onRecovery: (() => Promise<void> | void) | undefined;
  private readonly onChannelReconnect: (() => Promise<void> | void) | undefined;
  private readonly alarms: AlarmApi;
  private readonly maxTabs: number;
  private activeTaskId: string | null = null;
  private reservedTabs = 0;
  /** Serializes overlapping kicks so two callers cannot both claim the slot. */
  private kickQueue: Promise<void> = Promise.resolve();

  constructor(options: SchedulerOptions) {
    this.store = options.store;
    this.startTask = options.startTask;
    this.onTaskError = options.onTaskError;
    this.onRecovery = options.onRecovery;
    this.onChannelReconnect = options.onChannelReconnect;
    this.alarms = options.alarms ?? defaultAlarmApi();
    this.maxTabs = Math.max(1, options.maxTabs ?? 1);
  }

  get activeTask(): string | null {
    return this.activeTaskId;
  }

  get idle(): boolean {
    return this.activeTaskId === null;
  }

  /** Collection is deliberately serialized to one browser task at a time. */
  get maxConcurrentTasks(): number {
    return 1;
  }

  get tabLimit(): number {
    return this.maxTabs;
  }

  get tabsInUse(): number {
    return this.reservedTabs;
  }

  /**
   * Reserves one collection tab. The runner must release it when the tab is
   * closed; a `false` result means the conservative tab budget is exhausted.
   */
  reserveTab(): boolean {
    if (this.reservedTabs >= this.maxTabs) {
      return false;
    }
    this.reservedTabs += 1;
    return true;
  }

  releaseTab(): void {
    this.reservedTabs = Math.max(0, this.reservedTabs - 1);
  }

  /** Registers the periodic alarms. Safe to call on every worker start. */
  registerAlarms(): void {
    this.alarms.create(TASK_RECOVERY_ALARM, { periodInMinutes: TASK_RECOVERY_PERIOD_MINUTES });
    // The pre-channel runtime registered a `native-reconnect` alarm; clear it so
    // a stale alarm does not keep firing after the rename.
    this.alarms.clear('native-reconnect');
    this.alarms.create(CHANNEL_RECONNECT_ALARM, {
      periodInMinutes: CHANNEL_RECONNECT_PERIOD_MINUTES,
    });
  }

  /** Wires alarm delivery. Returns an unsubscribe function. */
  attach(): () => void {
    const listener = (alarm: { name?: string }): void => {
      if (alarm.name === undefined) {
        return;
      }
      void this.handleAlarm(alarm.name);
    };

    this.alarms.onAlarm.addListener(listener);
    return () => {
      this.alarms.onAlarm.removeListener(listener);
    };
  }

  async handleAlarm(name: string): Promise<void> {
    if (name === TASK_RECOVERY_ALARM) {
      await this.onRecovery?.();
      await this.kick();
      return;
    }
    if (name === CHANNEL_RECONNECT_ALARM) {
      await this.onChannelReconnect?.();
    }
  }

  /**
   * Starts the next accepted task when the browser is idle.
   *
   * Kicks are serialized: concurrent callers (bootstrap, a `collect.task`
   * envelope and the recovery alarm can all race) queue behind one another, so
   * the slot check and `nextAccepted()` can never be interleaved.
   */
  kick(): Promise<TaskRecord | undefined> {
    const run = this.kickQueue.then(
      () => this.kickOnce(),
      () => this.kickOnce(),
    );
    this.kickQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private async kickOnce(): Promise<TaskRecord | undefined> {
    if (this.activeTaskId !== null || this.startTask === undefined) {
      return undefined;
    }

    const next = await this.store.nextAccepted();
    if (next === undefined) {
      return undefined;
    }

    this.activeTaskId = next.taskId;
    try {
      await this.startTask(next);
    } catch (error) {
      this.activeTaskId = null;
      this.onTaskError?.(next, error);
    }
    return next;
  }

  /** Releases the active slot after a task finishes, then starts the next. */
  async release(taskId: string): Promise<void> {
    if (this.activeTaskId !== taskId) {
      return;
    }
    this.activeTaskId = null;
    await this.kick();
  }

  /** Number of tasks waiting behind the active one. */
  async queuedCount(): Promise<number> {
    const accepted = await this.store.listByStatus('accepted');
    return accepted.filter((task) => task.kind !== 'quick' && task.kind !== 'session').length;
  }
}
