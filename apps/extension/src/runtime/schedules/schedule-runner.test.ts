import { describe, expect, it, vi } from 'vitest';
import { taskDefaults } from '../task/model.ts';

import type { TaskRecord } from '../../host/storage/db.ts';

import type { CollectionSchedule } from './schedule.ts';
import {
  ScheduleRunner,
  scheduleOutcomeForTask,
  type ScheduleRunnerSchedules,
} from './schedule-runner.ts';

function schedule(overrides: Partial<CollectionSchedule> = {}): CollectionSchedule {
  return {
    id: 'schedule:00000000-0000-4000-8000-000000000001',
    name: 'Morning search',
    platform: 'etsy',
    action: 'search',
    query: 'mug',
    url: 'https://www.etsy.com/search?q=mug',
    mode: 'remind',
    sync: 'local',
    cadence: { type: 'daily', time: '09:00' },
    jitterMinutes: 0,
    enabled: true,
    nextRunAt: '2026-12-11T09:00:00.000Z',
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
    ...overrides,
  };
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    ...taskDefaults(),
    taskId: 'task-1',
    status: 'failed',
    recordsCollected: 0,
    updatedAt: '2026-12-11T09:00:00.000Z',
    scheduleId: 'schedule:00000000-0000-4000-8000-000000000001',
    ...overrides,
  };
}

function fakeSchedules(overrides: Partial<ScheduleRunnerSchedules> = {}): ScheduleRunnerSchedules {
  return {
    due: vi.fn(async () => []),
    pendingReminders: vi.fn(async () => []),
    recordReminder: vi.fn(async () => undefined),
    beginRun: vi.fn(async () => true),
    skipRun: vi.fn(async () => undefined),
    recordOutcome: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe('ScheduleRunner.tick', () => {
  it('records reminders before dispatching the automatic plan', async () => {
    const events: string[] = [];
    const reminder = schedule({ id: 'schedule:00000000-0000-4000-8000-000000000001' });
    const auto = schedule({
      id: 'schedule:00000000-0000-4000-8000-000000000002',
      mode: 'auto',
      autoConfirmedAt: '2026-12-10T00:00:00.000Z',
    });
    const schedules = fakeSchedules({
      due: vi.fn(async () => [auto, reminder]),
      recordReminder: vi.fn(async (id) => {
        events.push(`reminder:${id}`);
      }),
      pendingReminders: vi.fn(async () => {
        events.push('pending');
        return [reminder];
      }),
      beginRun: vi.fn(async (id) => {
        events.push(`begin:${id}`);
        return true;
      }),
    });
    const runner = new ScheduleRunner({
      schedules,
      scheduler: {
        idle: true,
        kick: vi.fn(async () => {
          events.push('kick');
        }),
      },
      dispatcher: {
        accept: vi.fn(async (input) => {
          events.push(`accept:${input.scheduleId}`);
        }),
      },
      pacing: { isBlocked: vi.fn(async () => undefined) },
      isUrlAllowed: () => true,
      createTaskId: () => 'task-scheduled',
      onReminderCount: (count) => {
        events.push(`badge:${count}`);
      },
    });

    await runner.tick();

    expect(events).toEqual([
      `reminder:${reminder.id}`,
      'pending',
      'badge:1',
      `begin:${auto.id}`,
      `accept:${auto.id}`,
      'kick',
    ]);
  });

  it('does not dispatch an automatic plan while the scheduler is busy', async () => {
    const auto = schedule({ mode: 'auto', autoConfirmedAt: '2026-12-10T00:00:00.000Z' });
    const beginRun = vi.fn(async () => true);
    const schedules = fakeSchedules({
      due: vi.fn(async () => [auto]),
      beginRun,
    });
    const accept = vi.fn(async () => undefined);
    const runner = new ScheduleRunner({
      schedules,
      scheduler: { idle: false, kick: vi.fn(async () => undefined) },
      dispatcher: { accept },
      pacing: { isBlocked: vi.fn(async () => undefined) },
      isUrlAllowed: () => true,
    });

    await runner.tick();

    expect(beginRun).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });

  it('skips a disabled platform before beginRun, accept or kick', async () => {
    const auto = schedule({ mode: 'auto', autoConfirmedAt: '2026-12-10T00:00:00.000Z' });
    const beginRun = vi.fn(async () => true);
    const skipRun = vi.fn(async () => undefined);
    const accept = vi.fn(async () => undefined);
    const kick = vi.fn(async () => undefined);
    const schedules = fakeSchedules({
      due: vi.fn(async () => [auto]),
      beginRun,
      skipRun,
    });
    const runner = new ScheduleRunner({
      schedules,
      scheduler: { idle: true, kick },
      dispatcher: { accept },
      pacing: { isBlocked: vi.fn(async () => undefined) },
      isPlatformEnabled: async () => false,
      isUrlAllowed: () => true,
    });

    await runner.tick();

    expect(skipRun).toHaveBeenCalledWith(auto.id, 'PLATFORM_DISABLED');
    expect(beginRun).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
    expect(kick).not.toHaveBeenCalled();
  });

  it('skips and advances an automatic plan when pacing is blocked', async () => {
    const auto = schedule({ mode: 'auto', autoConfirmedAt: '2026-12-10T00:00:00.000Z' });
    const beginRun = vi.fn(async () => true);
    const skipRun = vi.fn(async () => undefined);
    const schedules = fakeSchedules({
      due: vi.fn(async () => [auto]),
      beginRun,
      skipRun,
    });
    const accept = vi.fn(async () => undefined);
    const runner = new ScheduleRunner({
      schedules,
      scheduler: { idle: true, kick: vi.fn(async () => undefined) },
      dispatcher: { accept },
      pacing: { isBlocked: vi.fn(async () => 'CAPTCHA') },
      isUrlAllowed: () => true,
    });

    await runner.tick();

    expect(skipRun).toHaveBeenCalledWith(auto.id, 'CAPTCHA');
    expect(beginRun).not.toHaveBeenCalled();
    expect(accept).not.toHaveBeenCalled();
  });
});

describe('scheduleOutcomeForTask', () => {
  it('marks auth mismatches and pre-request pacing failures as skipped', () => {
    expect(scheduleOutcomeForTask(task({ errorCode: 'AUTH_STATE_MISMATCH' }))).toEqual({
      status: 'skipped',
      error: 'AUTH_STATE_MISMATCH',
    });
    for (const code of ['CAPTCHA', 'RATE_LIMITED', 'FORBIDDEN', 'PLATFORM_DISABLED']) {
      expect(scheduleOutcomeForTask(task({ errorCode: code }))).toEqual({
        status: 'skipped',
        error: code,
      });
    }
  });

  it('keeps genuine extraction failures as failed', () => {
    expect(
      scheduleOutcomeForTask(task({ errorCode: 'EXTRACTION_FAILED', error: 'Page changed' })),
    ).toEqual({ status: 'failed', error: 'Page changed' });
  });

  it('maps completed and cancelled tasks without moving the cadence', async () => {
    expect(scheduleOutcomeForTask(task({ status: 'completed' }))).toEqual({
      status: 'completed',
    });
    expect(scheduleOutcomeForTask(task({ status: 'cancelled' }))).toEqual({
      status: 'skipped',
      error: 'CANCELLED',
    });
    expect(scheduleOutcomeForTask(task({ scheduleId: undefined }))).toBeUndefined();
  });
});

describe('ScheduleRunner.recordOutcome', () => {
  it('writes the mapped skipped outcome for an auth mismatch', async () => {
    const recordOutcome = vi.fn(async () => undefined);
    const schedules = fakeSchedules({ recordOutcome });
    const runner = new ScheduleRunner({
      schedules,
      scheduler: { idle: true, kick: vi.fn(async () => undefined) },
      dispatcher: { accept: vi.fn(async () => undefined) },
      pacing: { isBlocked: vi.fn(async () => undefined) },
    });

    await expect(runner.recordOutcome(task({ errorCode: 'AUTH_STATE_MISMATCH' }))).resolves.toBe(
      true,
    );
    expect(recordOutcome).toHaveBeenCalledWith(
      'schedule:00000000-0000-4000-8000-000000000001',
      'skipped',
      'AUTH_STATE_MISMATCH',
    );
  });
});
