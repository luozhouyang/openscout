import { AppError } from '@product-scout/shared';

import { PLATFORM_MANIFESTS } from '../../platforms/platform-manifest.ts';
import type { TaskRecord } from '../../host/storage/db.ts';

import {
  CollectionScheduleSchema,
  ScheduleCadenceSchema,
  type CollectionSchedule,
  type ScheduleCadence,
  type ScheduleStatus,
} from './schedule.ts';

export interface ScheduleServiceOptions {
  load: () => Promise<CollectionSchedule[]>;
  save: (schedules: CollectionSchedule[]) => Promise<void>;
  /** Injectable clock used by every due/cadence calculation. */
  now?: () => Date;
  /** Injectable jitter source; defaults to Math.random. */
  random?: () => number;
  /** IANA zone for daily/weekly wall-clock times; defaults to the system zone. */
  timeZone?: string;
}

export interface DueSchedules {
  /** Schedules that are due and still inside the catch-up grace window. */
  run: CollectionSchedule[];
  /** Schedules that were skipped because their window expired. */
  skipped: string[];
}

type SchedulableTask = Pick<TaskRecord, 'taskId' | 'status' | 'error'>;

const AUTO_MIN_INTERVAL_MINUTES = 24 * 60;
const DEFAULT_AUTO_MAX_PAGES = 1;
const DEFAULT_AUTO_MAX_ITEMS = 100;

/** Draft fields a user may clear; the service removes rather than merges them. */
const CLEARABLE_OPTIONAL_FIELDS = ['query', 'maxItems', 'maxPages', 'expectedAuthState'] as const;

function cadenceKey(value: unknown): string {
  const parsed = ScheduleCadenceSchema.safeParse(value);
  return parsed.success ? JSON.stringify(parsed.data) : JSON.stringify(value ?? null);
}

/**
 * Applies null/empty-string clearing for optional draft fields.
 *
 * Only keys present in the raw draft are touched, so partial updates that do
 * not mention a field still preserve it. The options page sends `null` for a
 * cleared field.
 */
function clearOptionalDraftFields(
  candidate: Record<string, unknown>,
  raw: Record<string, unknown>,
): void {
  for (const key of CLEARABLE_OPTIONAL_FIELDS) {
    if (!(key in raw)) {
      // Drafts replace optional fields rather than patching them; a field the
      // draft does not mention means "not set".
      delete candidate[key];
      continue;
    }
    const value = raw[key];
    if (value === undefined || value === null) {
      delete candidate[key];
      continue;
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed === '') {
        delete candidate[key];
      } else {
        candidate[key] = trimmed;
      }
      continue;
    }
    candidate[key] = value;
  }
}

function invalidInput(message: string): AppError {
  return new AppError('INVALID_INPUT', message);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stripUndefined(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));
}

function truncateError(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.length > 500 ? value.slice(0, 500) : value;
}

interface ZoneParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function partsInZone(date: Date, timeZone: string): ZoneParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const read = (type: string): number =>
    Number(parts.find((part) => part.type === type)?.value ?? '0');
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour') % 24,
    minute: read('minute'),
    second: read('second'),
  };
}

function zoneOffsetMs(date: Date, timeZone: string): number {
  const p = partsInZone(date, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

function localTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const guess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  // Two corrections cover DST boundaries in both directions.
  const first = new Date(guess.getTime() - zoneOffsetMs(guess, timeZone));
  return new Date(guess.getTime() - zoneOffsetMs(first, timeZone));
}

function nextDaily(from: Date, time: string, timeZone: string): Date {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const local = partsInZone(from, timeZone);
  let candidate = localTimeToUtc(local.year, local.month, local.day, hour, minute, timeZone);
  if (candidate.getTime() <= from.getTime()) {
    const nextDay = new Date(Date.UTC(local.year, local.month - 1, local.day + 1));
    candidate = localTimeToUtc(
      nextDay.getUTCFullYear(),
      nextDay.getUTCMonth() + 1,
      nextDay.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
  }
  return candidate;
}

function nextWeekly(from: Date, weekdays: readonly number[], time: string, timeZone: string): Date {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const wanted = new Set(weekdays);
  const local = partsInZone(from, timeZone);
  for (let offset = 0; offset <= 7; offset += 1) {
    const day = new Date(Date.UTC(local.year, local.month - 1, local.day + offset));
    if (!wanted.has(day.getUTCDay())) {
      continue;
    }
    const candidate = localTimeToUtc(
      day.getUTCFullYear(),
      day.getUTCMonth() + 1,
      day.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
    if (candidate.getTime() > from.getTime()) {
      return candidate;
    }
  }
  // Valid weekly cadences always have a match within eight days.
  return new Date(from.getTime() + 7 * 24 * 60 * 60_000);
}

function nextCadenceTime(cadence: ScheduleCadence, from: Date, timeZone: string): Date {
  switch (cadence.type) {
    case 'daily':
      return nextDaily(from, cadence.time, timeZone);
    case 'weekly':
      return nextWeekly(from, cadence.weekdays, cadence.time, timeZone);
    case 'interval':
      return new Date(from.getTime() + cadence.minutes * 60_000);
  }
}

function nextRunAtFor(
  cadence: ScheduleCadence,
  from: Date,
  timeZone: string,
  random: () => number,
  jitterMinutes: number,
): Date {
  const base = nextCadenceTime(cadence, from, timeZone);
  if (jitterMinutes <= 0) {
    return base.getTime() > from.getTime() ? base : new Date(from.getTime() + 1);
  }
  const jitter = Math.floor(random() * jitterMinutes * 60_000);
  const candidate = new Date(base.getTime() + jitter);
  return candidate.getTime() > from.getTime() ? candidate : new Date(from.getTime() + 1);
}

function hostPatternMatches(url: URL, pattern: string): boolean {
  const match = /^(https?):\/\/(\*\.)?([^/]+)(?:\/.*)?$/u.exec(pattern);
  if (match === null) {
    return false;
  }
  const [, scheme, wildcard, host] = match as unknown as [
    string,
    string,
    string | undefined,
    string,
  ];
  if (url.protocol !== `${scheme}:`) {
    return false;
  }
  const hostname = url.hostname.toLowerCase();
  const patternHost = host.toLowerCase();
  if (wildcard !== undefined) {
    return hostname === patternHost || hostname.endsWith(`.${patternHost}`);
  }
  return hostname === patternHost;
}

/**
 * Checks a schedule URL against the platform's declared host permissions.
 *
 * The browser match pattern is intentionally normalized to scheme + hostname
 * instead of a substring check, so `https://www.etsy.com.evil.example/*` can
 * never pass as Etsy.
 */
export function isScheduleUrlAllowed(platform: string, url: string): boolean {
  const manifest = PLATFORM_MANIFESTS.find((entry) => entry.platform === platform);
  if (manifest === undefined) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return manifest.hostPermissions.some((pattern) => hostPatternMatches(parsed, pattern));
}

/**
 * Stores, validates and advances collection schedules.
 *
 * Mutations are serialized because the alarm, the popup and the options page
 * can all call in at once; `beginRun` in particular must never dispatch the
 * same schedule twice. Read-only helpers intentionally bypass the queue so a
 * long-running save cannot block a state snapshot.
 */
export class ScheduleService {
  private readonly loadSchedules: () => Promise<CollectionSchedule[]>;
  private readonly saveSchedules: (schedules: CollectionSchedule[]) => Promise<void>;
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly timeZone: string;
  private queue: Promise<void> = Promise.resolve();

  constructor(options: ScheduleServiceOptions) {
    this.loadSchedules = options.load;
    this.saveSchedules = options.save;
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? (() => Math.random());
    this.timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.queue.then(operation, operation);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  async list(): Promise<CollectionSchedule[]> {
    return this.loadSchedules();
  }

  /** Schedules whose next run is due and that are not already running. */
  async due(now: Date = this.now()): Promise<CollectionSchedule[]> {
    const schedules = await this.loadSchedules();
    return schedules
      .filter(
        (schedule) =>
          schedule.enabled &&
          schedule.lastStatus !== 'running' &&
          Date.parse(schedule.nextRunAt) <= now.getTime(),
      )
      .sort((left, right) => left.nextRunAt.localeCompare(right.nextRunAt));
  }

  /**
   * Accepts a form draft and returns the persisted schedule.
   *
   * `id`, `createdAt`, `updatedAt` and `nextRunAt` may be omitted; the service
   * fills them before schema validation. Phase 1.5 only accepts local sync.
   */
  save(input: unknown): Promise<CollectionSchedule> {
    return this.exclusive(async () => {
      const raw = asRecord(input);
      if (raw === undefined) {
        throw invalidInput('A schedule object is required');
      }
      const patch = stripUndefined(raw);

      const schedules = await this.loadSchedules();
      const requestedId = typeof patch['id'] === 'string' ? patch['id'] : undefined;
      const existing =
        requestedId === undefined
          ? undefined
          : schedules.find((schedule) => schedule.id === requestedId);
      if ((patch['sync'] ?? existing?.sync ?? 'local') === 'desktop') {
        throw new AppError(
          'NOT_IMPLEMENTED',
          'Desktop sync is not available yet; schedules are stored locally',
        );
      }
      const id = existing?.id ?? requestedId ?? `schedule:${crypto.randomUUID()}`;
      const now = this.now();
      const candidate = {
        ...existing,
        ...patch,
        id,
        sync: patch['sync'] ?? existing?.sync ?? 'local',
        mode: patch['mode'] ?? existing?.mode ?? 'remind',
        enabled: patch['enabled'] ?? existing?.enabled ?? true,
        jitterMinutes: patch['jitterMinutes'] ?? existing?.jitterMinutes ?? 0,
        createdAt: existing?.createdAt ?? patch['createdAt'] ?? now.toISOString(),
        updatedAt: now.toISOString(),
      } as Record<string, unknown>;
      clearOptionalDraftFields(candidate, raw);

      if (candidate['mode'] === 'auto') {
        if (candidate['maxPages'] === undefined) {
          candidate['maxPages'] = DEFAULT_AUTO_MAX_PAGES;
        }
        if (candidate['maxItems'] === undefined) {
          candidate['maxItems'] = DEFAULT_AUTO_MAX_ITEMS;
        }
        if (
          typeof candidate['autoConfirmedAt'] !== 'string' ||
          candidate['autoConfirmedAt'].length === 0
        ) {
          throw invalidInput('Automatic schedules require an explicit risk confirmation');
        }
        const cadence = ScheduleCadenceSchema.safeParse(candidate['cadence']);
        if (
          cadence.success &&
          cadence.data.type === 'interval' &&
          cadence.data.minutes < AUTO_MIN_INTERVAL_MINUTES
        ) {
          throw invalidInput('Automatic interval schedules must run at most once per day');
        }
      }

      const cadence = ScheduleCadenceSchema.safeParse(candidate['cadence']);
      const computeNextRunAt = (): string =>
        cadence.success
          ? nextRunAtFor(
              cadence.data,
              now,
              this.timeZone,
              this.random,
              typeof candidate['jitterMinutes'] === 'number' ? candidate['jitterMinutes'] : 0,
            ).toISOString()
          : now.toISOString();

      // A draft nextRunAt is only meaningful when creating a plan in the
      // future. Edits always derive the next window from cadence, jitter and
      // the current clock so a stale timestamp cannot fire immediately.
      const explicitDraftNext =
        typeof raw['nextRunAt'] === 'string' && raw['nextRunAt'].length > 0
          ? raw['nextRunAt']
          : undefined;
      const existingNextMs = existing === undefined ? undefined : Date.parse(existing.nextRunAt);
      const staleExisting =
        existing !== undefined &&
        (existingNextMs === undefined ||
          !Number.isFinite(existingNextMs) ||
          existingNextMs <= now.getTime());
      const cadenceChanged =
        existing !== undefined && cadenceKey(candidate['cadence']) !== cadenceKey(existing.cadence);
      const jitterChanged =
        existing !== undefined && candidate['jitterMinutes'] !== existing.jitterMinutes;
      const reEnabled =
        existing !== undefined && existing.enabled === false && candidate['enabled'] === true;

      if (existing === undefined) {
        candidate['nextRunAt'] =
          explicitDraftNext !== undefined && Date.parse(explicitDraftNext) > now.getTime()
            ? explicitDraftNext
            : computeNextRunAt();
      } else if (cadenceChanged || jitterChanged || reEnabled || staleExisting) {
        candidate['nextRunAt'] = computeNextRunAt();
      } else {
        candidate['nextRunAt'] = existing.nextRunAt;
      }

      const parsed = CollectionScheduleSchema.safeParse(candidate);
      if (!parsed.success) {
        const detail = parsed.error.issues
          .map((issue) => `${issue.path.join('.') || 'schedule'}: ${issue.message}`)
          .join('; ');
        throw invalidInput(detail);
      }
      const schedule = parsed.data;

      if (!isScheduleUrlAllowed(schedule.platform, schedule.url)) {
        throw invalidInput(`URL ${schedule.url} does not belong to ${schedule.platform}`);
      }

      if (schedule.mode === 'auto' && schedule.enabled) {
        const conflict = schedules.find(
          (other) =>
            other.id !== schedule.id &&
            other.platform === schedule.platform &&
            other.mode === 'auto' &&
            other.enabled,
        );
        if (conflict !== undefined) {
          throw invalidInput(
            `An enabled automatic schedule already exists for ${schedule.platform}`,
          );
        }
      }

      const next =
        existing === undefined
          ? [...schedules, schedule]
          : schedules.map((current) => (current.id === schedule.id ? schedule : current));
      await this.saveSchedules(next);
      return schedule;
    });
  }

  remove(id: string): Promise<void> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      await this.saveSchedules(schedules.filter((schedule) => schedule.id !== id));
    });
  }

  setEnabled(id: string, enabled: boolean): Promise<CollectionSchedule | undefined> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const index = schedules.findIndex((schedule) => schedule.id === id);
      if (index === -1) {
        return undefined;
      }
      const current = schedules[index]!;
      if (enabled && current.mode === 'auto') {
        const conflict = schedules.find(
          (other) =>
            other.id !== current.id &&
            other.platform === current.platform &&
            other.mode === 'auto' &&
            other.enabled,
        );
        if (conflict !== undefined) {
          throw invalidInput(
            `An enabled automatic schedule already exists for ${current.platform}`,
          );
        }
      }
      const now = this.now();
      const shouldRecomputeNext =
        enabled &&
        (!current.enabled ||
          Date.parse(current.nextRunAt) <= now.getTime() ||
          Number.isNaN(Date.parse(current.nextRunAt)));
      const next = {
        ...current,
        enabled,
        ...(shouldRecomputeNext
          ? {
              nextRunAt: nextRunAtFor(
                current.cadence,
                now,
                this.timeZone,
                this.random,
                current.jitterMinutes,
              ).toISOString(),
            }
          : {}),
        updatedAt: now.toISOString(),
      };
      await this.saveSchedules(
        schedules.map((schedule, position) => (position === index ? next : schedule)),
      );
      return next;
    });
  }

  /** Returns a due/idle schedule for immediate dispatch; it does not run it. */
  async runNow(id: string): Promise<CollectionSchedule | undefined> {
    const schedules = await this.loadSchedules();
    const schedule = schedules.find((candidate) => candidate.id === id);
    if (schedule === undefined || schedule.lastStatus === 'running') {
      return undefined;
    }
    return schedule;
  }

  recordReminder(id: string): Promise<void> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const index = schedules.findIndex((schedule) => schedule.id === id);
      if (index === -1) {
        return;
      }
      const now = this.now();
      const current = schedules[index]!;
      // Two overlapping ticks may both have observed the same due window.
      if (current.lastStatus === 'running' || Date.parse(current.nextRunAt) > now.getTime()) {
        return;
      }
      const next = {
        ...current,
        lastStatus: 'reminded' as const,
        nextRunAt: nextRunAtFor(
          current.cadence,
          now,
          this.timeZone,
          this.random,
          current.jitterMinutes,
        ).toISOString(),
        updatedAt: now.toISOString(),
        lastError: undefined,
      };
      await this.saveSchedules(
        schedules.map((schedule, position) => (position === index ? next : schedule)),
      );
    });
  }

  async pendingReminders(): Promise<CollectionSchedule[]> {
    const schedules = await this.loadSchedules();
    return schedules.filter(
      (schedule) =>
        schedule.enabled && schedule.mode === 'remind' && schedule.lastStatus === 'reminded',
    );
  }

  acknowledgeReminders(): Promise<void> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const now = this.now();
      let changed = false;
      const next = schedules.map((schedule) => {
        if (schedule.lastStatus !== 'reminded') {
          return schedule;
        }
        changed = true;
        return {
          ...schedule,
          lastStatus: 'skipped' as const,
          updatedAt: now.toISOString(),
        };
      });
      if (changed) {
        await this.saveSchedules(next);
      }
    });
  }

  /**
   * Reserves a schedule for one task and immediately advances its next run.
   *
   * The `running` guard is persisted, so a worker restart or overlapping tick
   * cannot dispatch the same schedule twice. Returns false when another task
   * already owns it.
   */
  beginRun(id: string, taskId: string): Promise<boolean> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const index = schedules.findIndex((schedule) => schedule.id === id);
      if (index === -1) {
        return false;
      }
      const current = schedules[index]!;
      if (current.lastStatus === 'running') {
        return false;
      }
      const now = this.now();
      const next = {
        ...current,
        lastRunAt: now.toISOString(),
        lastTaskId: taskId,
        lastStatus: 'running' as const,
        nextRunAt: nextRunAtFor(
          current.cadence,
          now,
          this.timeZone,
          this.random,
          current.jitterMinutes,
        ).toISOString(),
        updatedAt: now.toISOString(),
        lastError: undefined,
      };
      await this.saveSchedules(
        schedules.map((schedule, position) => (position === index ? next : schedule)),
      );
      return true;
    });
  }

  /** Writes the terminal state without moving the already-advanced next run. */
  recordOutcome(
    id: string,
    status: Extract<ScheduleStatus, 'completed' | 'failed' | 'skipped'>,
    error?: string,
  ): Promise<void> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const index = schedules.findIndex((schedule) => schedule.id === id);
      if (index === -1) {
        return;
      }
      const now = this.now();
      const message = truncateError(error);
      const next = {
        ...schedules[index]!,
        lastStatus: status,
        updatedAt: now.toISOString(),
        ...(message === undefined ? { lastError: undefined } : { lastError: message }),
      };
      await this.saveSchedules(
        schedules.map((schedule, position) => (position === index ? next : schedule)),
      );
    });
  }

  /**
   * Skips a schedule before dispatch (budget, cooldown, auth mismatch) and
   * advances it so the next tick does not retry the same window forever.
   */
  skipRun(id: string, reason: string): Promise<void> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const index = schedules.findIndex((schedule) => schedule.id === id);
      if (index === -1) {
        return;
      }
      const now = this.now();
      const current = schedules[index]!;
      // Only a currently due window can be skipped; a concurrent tick or a
      // manual run must not advance the cadence twice.
      if (Date.parse(current.nextRunAt) > now.getTime()) {
        return;
      }
      const next = {
        ...current,
        lastStatus: 'skipped' as const,
        lastError: truncateError(reason),
        nextRunAt: nextRunAtFor(
          current.cadence,
          now,
          this.timeZone,
          this.random,
          current.jitterMinutes,
        ).toISOString(),
        updatedAt: now.toISOString(),
      };
      await this.saveSchedules(
        schedules.map((schedule, position) => (position === index ? next : schedule)),
      );
    });
  }

  /**
   * Repairs schedules left `running` by a worker restart.
   *
   * A task that still exists and is active stays running; a terminal task
   * writes its outcome; a missing task is marked skipped without dispatching
   * anything again.
   */
  reconcile(tasks: readonly SchedulableTask[]): Promise<void> {
    return this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      if (!schedules.some((schedule) => schedule.lastStatus === 'running')) {
        return;
      }
      const byTaskId = new Map(tasks.map((task) => [task.taskId, task]));
      const now = this.now();
      let changed = false;
      const next = schedules.map((schedule) => {
        if (schedule.lastStatus !== 'running') {
          return schedule;
        }
        const task =
          schedule.lastTaskId === undefined ? undefined : byTaskId.get(schedule.lastTaskId);
        if (task === undefined) {
          changed = true;
          return {
            ...schedule,
            lastStatus: 'skipped' as const,
            lastError: 'TASK_NOT_FOUND',
            updatedAt: now.toISOString(),
          };
        }
        const patch =
          task.status === 'completed'
            ? { lastStatus: 'completed' as const, lastError: undefined }
            : task.status === 'failed'
              ? { lastStatus: 'failed' as const, lastError: truncateError(task.error) }
              : task.status === 'cancelled'
                ? { lastStatus: 'skipped' as const, lastError: 'CANCELLED' }
                : undefined;
        if (patch === undefined) {
          return schedule;
        }
        changed = true;
        return { ...schedule, ...patch, updatedAt: now.toISOString() };
      });
      if (changed) {
        await this.saveSchedules(next);
      }
    });
  }

  /**
   * Handles windows missed while the browser was closed.
   *
   * Only the most recent window is considered: if it is within `graceMinutes`
   * the schedule is returned for the caller to dispatch; otherwise it is
   * marked skipped and advanced once. No storm of backfilled runs is created.
   */
  async catchUp(graceMinutes: number): Promise<DueSchedules> {
    const result = await this.exclusive(async () => {
      const schedules = await this.loadSchedules();
      const now = this.now();
      const nowMs = now.getTime();
      const graceMs = Math.max(0, graceMinutes) * 60_000;
      const run: CollectionSchedule[] = [];
      const skipped: string[] = [];
      let changed = false;
      const next = schedules.map((schedule) => {
        if (
          !schedule.enabled ||
          schedule.lastStatus === 'running' ||
          Date.parse(schedule.nextRunAt) > nowMs
        ) {
          return schedule;
        }
        const dueAt = Date.parse(schedule.nextRunAt);
        if (nowMs - dueAt <= graceMs) {
          run.push(schedule);
          return schedule;
        }
        skipped.push(schedule.id);
        changed = true;
        return {
          ...schedule,
          lastStatus: 'skipped' as const,
          lastError: 'MISSED_WINDOW',
          nextRunAt: nextRunAtFor(
            schedule.cadence,
            now,
            this.timeZone,
            this.random,
            schedule.jitterMinutes,
          ).toISOString(),
          updatedAt: now.toISOString(),
        };
      });
      if (changed) {
        await this.saveSchedules(next);
      }
      return { run, skipped };
    });
    return result;
  }
}
