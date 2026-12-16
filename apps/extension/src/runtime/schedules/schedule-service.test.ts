import { describe, expect, it } from 'vitest';

import type { CollectionSchedule } from './schedule.ts';
import { ScheduleService, type ScheduleServiceOptions } from './schedule-service.ts';

const base: CollectionSchedule = {
  id: 'schedule:00000000-0000-4000-8000-000000000000',
  name: 'Daily mug search',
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
};

function createService(
  now: Date,
  initial: CollectionSchedule[] = [base],
  overrides: Partial<ScheduleServiceOptions> = {},
) {
  let schedules = [...initial];
  const service = new ScheduleService({
    load: async () => schedules,
    save: async (next) => {
      schedules = next;
    },
    now: () => now,
    random: () => 0,
    // Fixed zone so daily 09:00 does not depend on the test machine.
    timeZone: 'UTC',
    ...overrides,
  });
  return {
    service,
    current: () => schedules,
    set: (next: CollectionSchedule[]) => {
      schedules = next;
    },
  };
}

function autoDraft(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: 'Auto mug search',
    platform: 'etsy',
    action: 'search',
    query: 'mug',
    url: 'https://www.etsy.com/search?q=mug',
    mode: 'auto',
    sync: 'local',
    autoConfirmedAt: '2026-12-10T00:00:00.000Z',
    cadence: { type: 'daily', time: '09:00' },
    jitterMinutes: 0,
    enabled: true,
    ...overrides,
  };
}

describe('ScheduleService', () => {
  it('returns due schedules', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    expect(await service.due()).toHaveLength(1);
  });

  it('advances a reminded schedule to the next day', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    const [schedule] = await service.due();
    await service.recordReminder(schedule!.id);
    expect((await service.list())[0]?.nextRunAt).toBe('2026-12-12T09:00:00.000Z');
  });

  it('catches up only within the grace window', async () => {
    const { service } = createService(new Date('2026-12-11T13:00:00.000Z'));
    const result = await service.catchUp(180);
    expect(result).toEqual({ run: [], skipped: [base.id] });
  });

  it('returns a missed window inside the grace period once', async () => {
    const { service } = createService(new Date('2026-12-11T11:30:00.000Z'));
    const result = await service.catchUp(180);
    expect(result.run.map((schedule) => schedule.id)).toEqual([base.id]);
    expect(result.skipped).toEqual([]);
    // catchUp does not advance an in-grace schedule; the dispatch path does.
    expect((await service.list())[0]?.nextRunAt).toBe(base.nextRunAt);
  });

  it('does not dispatch the same schedule twice while it is running', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    expect(await service.beginRun(base.id, 'task-1')).toBe(true);
    expect(await service.beginRun(base.id, 'task-2')).toBe(false);
    expect(await service.due()).toHaveLength(0);
  });

  it('records the terminal outcome without moving the next run again', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    await service.beginRun(base.id, 'task-1');
    const next = (await service.list())[0]?.nextRunAt;
    await service.recordOutcome(base.id, 'failed', 'RATE_LIMITED');
    const schedule = (await service.list())[0];
    expect(schedule?.lastStatus).toBe('failed');
    expect(schedule?.lastError).toBe('RATE_LIMITED');
    expect(schedule?.nextRunAt).toBe(next);
  });

  it('skipRun advances the cadence so the next tick does not retry', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    await service.skipRun(base.id, 'RATE_LIMITED');
    const schedule = (await service.list())[0];
    expect(schedule?.lastStatus).toBe('skipped');
    expect(schedule?.lastError).toBe('RATE_LIMITED');
    expect(schedule?.nextRunAt).toBe('2026-12-12T09:00:00.000Z');
  });

  it('tracks reminders until the user acknowledges them', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    await service.recordReminder(base.id);
    expect((await service.pendingReminders()).map((schedule) => schedule.id)).toEqual([base.id]);

    await service.acknowledgeReminders();
    expect(await service.pendingReminders()).toEqual([]);
    expect((await service.list())[0]?.lastStatus).toBe('skipped');
  });

  it('runNow returns the schedule without dispatching it', async () => {
    const { service, current } = createService(new Date('2026-12-11T09:01:00.000Z'));
    const schedule = await service.runNow(base.id);
    expect(schedule?.id).toBe(base.id);
    expect(current()[0]?.lastStatus).toBeUndefined();
  });

  it('runNow refuses a schedule that is already running', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'));
    await service.beginRun(base.id, 'task-1');
    await expect(service.runNow(base.id)).resolves.toBeUndefined();
  });

  it('reconciles a running schedule from its terminal task', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'), [
      { ...base, lastStatus: 'running', lastTaskId: 'task-1' },
    ]);
    await service.reconcile([{ taskId: 'task-1', status: 'failed', error: 'CAPTCHA' }]);
    const schedule = (await service.list())[0];
    expect(schedule?.lastStatus).toBe('failed');
    expect(schedule?.lastError).toBe('CAPTCHA');
  });

  it('reconciles a running schedule from a completed task', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'), [
      { ...base, lastStatus: 'running', lastTaskId: 'task-1' },
    ]);
    await service.reconcile([{ taskId: 'task-1', status: 'completed' }]);
    const schedule = (await service.list())[0];
    expect(schedule?.lastStatus).toBe('completed');
    expect(schedule?.lastError).toBeUndefined();
    expect(schedule?.nextRunAt).toBe(base.nextRunAt);
  });

  it('reconciles a running schedule whose task disappeared as skipped', async () => {
    const { service } = createService(new Date('2026-12-11T09:01:00.000Z'), [
      { ...base, lastStatus: 'running', lastTaskId: 'task-gone' },
    ]);
    await service.reconcile([]);
    const schedule = (await service.list())[0];
    expect(schedule?.lastStatus).toBe('skipped');
    expect(schedule?.nextRunAt).toBe(base.nextRunAt);
  });

  it('saves a draft with defaults and computes the next run', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    const schedule = await service.save({
      name: 'Morning search',
      platform: 'etsy',
      action: 'search',
      query: 'mug',
      url: 'https://www.etsy.com/search?q=mug',
      cadence: { type: 'daily', time: '09:00' },
    });

    expect(schedule.id).toMatch(/^schedule:[0-9a-f-]{36}$/u);
    expect(schedule.mode).toBe('remind');
    expect(schedule.sync).toBe('local');
    expect(schedule.jitterMinutes).toBe(0);
    expect(schedule.enabled).toBe(true);
    expect(schedule.nextRunAt).toBe('2026-12-11T09:00:00.000Z');
  });

  it('computes weekly schedules in the configured time zone', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    const schedule = await service.save({
      name: 'Monday search',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=mug',
      cadence: { type: 'weekly', weekdays: [1], time: '09:00' },
    });
    expect(schedule.nextRunAt).toBe('2026-12-14T09:00:00.000Z');
  });

  it('rejects desktop sync in Phase 1.5', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    await expect(
      service.save({
        name: 'Desktop search',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=mug',
        mode: 'remind',
        sync: 'desktop',
        cadence: { type: 'daily', time: '09:00' },
      }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
  });

  it('rejects a URL that does not belong to the platform manifest', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    await expect(
      service.save({
        name: 'Cross site',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com.evil.example/search?q=mug',
        mode: 'remind',
        cadence: { type: 'daily', time: '09:00' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('accepts an Amazon schedule URL and rejects lookalikes', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    const schedule = await service.save({
      name: 'Amazon mugs',
      platform: 'amazon',
      action: 'search',
      url: 'https://www.amazon.com/s?k=ceramic+mug',
      mode: 'remind',
      cadence: { type: 'daily', time: '09:00' },
    });
    expect(schedule.platform).toBe('amazon');

    await expect(
      service.save({
        name: 'Lookalike',
        platform: 'amazon',
        action: 'search',
        url: 'https://www.amazon.com.example.net/s?k=ceramic+mug',
        mode: 'remind',
        cadence: { type: 'daily', time: '09:00' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    await expect(
      service.save({
        name: 'Japan',
        platform: 'amazon',
        action: 'search',
        url: 'https://www.amazon.co.jp/s?k=ceramic+mug',
        mode: 'remind',
        cadence: { type: 'daily', time: '09:00' },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('requires a risk confirmation for automatic schedules', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    await expect(service.save(autoDraft({ autoConfirmedAt: undefined }))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('defaults automatic schedules to a single page and 100 items', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    const schedule = await service.save(autoDraft());
    expect(schedule.maxPages).toBe(1);
    expect(schedule.maxItems).toBe(100);
  });

  it('rejects automatic interval schedules shorter than 24 hours', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    await expect(
      service.save(autoDraft({ cadence: { type: 'interval', minutes: 60 } })),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  it('allows only one enabled automatic schedule per platform', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    await service.save(autoDraft());
    await expect(service.save(autoDraft({ name: 'Second auto search' }))).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });

  it('setEnabled refuses to enable a second automatic plan for the platform', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    const first = await service.save(autoDraft());
    const second = await service.save(autoDraft({ name: 'Disabled auto', enabled: false }));
    await expect(service.setEnabled(second.id, true)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(service.setEnabled(first.id, false)).resolves.toMatchObject({ enabled: false });
  });

  it('does not count disabled automatic schedules as conflicts', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), []);
    await service.save(autoDraft({ enabled: false }));
    await expect(service.save(autoDraft())).resolves.toMatchObject({
      mode: 'auto',
      enabled: true,
    });
  });
  it('ignores a draft nextRunAt and preserves a future window on a rename edit', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'));
    const schedule = await service.save({
      ...base,
      name: 'Renamed search',
      nextRunAt: '2020-01-01T00:00:00.000Z',
    });
    expect(schedule.name).toBe('Renamed search');
    expect(schedule.nextRunAt).toBe('2026-12-11T09:00:00.000Z');
  });

  it('recomputes nextRunAt when re-enabling a stale plan', async () => {
    const stale = {
      ...base,
      enabled: false,
      nextRunAt: '2026-12-01T09:00:00.000Z',
    };
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [stale]);
    const schedule = await service.save({
      ...stale,
      enabled: true,
      nextRunAt: '2026-12-01T09:00:00.000Z',
    });
    expect(schedule.enabled).toBe(true);
    expect(schedule.nextRunAt).toBe('2026-12-11T09:00:00.000Z');
  });

  it('recomputes nextRunAt when the cadence changes', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'));
    const schedule = await service.save({
      ...base,
      cadence: { type: 'daily', time: '10:00' },
    });
    expect(schedule.nextRunAt).toBe('2026-12-11T10:00:00.000Z');
  });

  it('recomputes nextRunAt when jitter changes', async () => {
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [base], {
      random: () => 0.5,
    });
    const schedule = await service.save({ ...base, jitterMinutes: 10 });
    expect(schedule.nextRunAt).toBe('2026-12-11T09:05:00.000Z');
  });

  it('recomputes a stale nextRunAt even when only the name changes', async () => {
    const stale = { ...base, nextRunAt: '2026-12-09T09:00:00.000Z' };
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [stale]);
    const schedule = await service.save({
      ...stale,
      name: 'Recovered search',
      nextRunAt: '2026-12-09T09:00:00.000Z',
    });
    expect(schedule.nextRunAt).toBe('2026-12-11T09:00:00.000Z');
  });

  it('clears optional fields when the draft sends null', async () => {
    const populated = {
      ...base,
      maxItems: 50,
      maxPages: 2,
      expectedAuthState: 'authenticated' as const,
    };
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [populated]);
    const schedule = await service.save({
      ...populated,
      query: null,
      maxItems: null,
      maxPages: null,
      expectedAuthState: null,
    });
    expect(schedule.query).toBeUndefined();
    expect(schedule.maxItems).toBeUndefined();
    expect(schedule.maxPages).toBeUndefined();
    expect(schedule.expectedAuthState).toBeUndefined();
  });

  it('clears optional fields when the draft sends an empty string or undefined', async () => {
    const populated = {
      ...base,
      maxItems: 50,
      maxPages: 2,
      expectedAuthState: 'authenticated' as const,
    };
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [populated]);
    const schedule = await service.save({
      ...populated,
      query: '',
      maxItems: undefined,
      maxPages: '',
      expectedAuthState: undefined,
    });
    expect(schedule.query).toBeUndefined();
    expect(schedule.maxItems).toBeUndefined();
    expect(schedule.maxPages).toBeUndefined();
    expect(schedule.expectedAuthState).toBeUndefined();
  });

  it('clears optional fields that are omitted from a full draft edit', async () => {
    const populated = {
      ...base,
      maxItems: 50,
      maxPages: 2,
      expectedAuthState: 'authenticated' as const,
    };
    const draft = { ...populated } as Record<string, unknown>;
    delete draft['query'];
    delete draft['maxItems'];
    delete draft['maxPages'];
    delete draft['expectedAuthState'];
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [populated]);
    const schedule = await service.save({ ...draft, name: 'No extras' });
    expect(schedule.query).toBeUndefined();
    expect(schedule.maxItems).toBeUndefined();
    expect(schedule.maxPages).toBeUndefined();
    expect(schedule.expectedAuthState).toBeUndefined();
  });

  it('preserves enabled when an edit does not change it', async () => {
    const disabled = { ...base, enabled: false };
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [disabled]);
    const schedule = await service.save({ ...disabled, name: 'Still disabled' });
    expect(schedule.enabled).toBe(false);
  });

  it('setEnabled recomputes a stale nextRunAt when enabling', async () => {
    const disabled = {
      ...base,
      enabled: false,
      nextRunAt: '2026-12-01T09:00:00.000Z',
    };
    const { service } = createService(new Date('2026-12-10T12:00:00.000Z'), [disabled]);
    const schedule = await service.setEnabled(disabled.id, true);
    expect(schedule?.enabled).toBe(true);
    expect(schedule?.nextRunAt).toBe('2026-12-11T09:00:00.000Z');
  });
});
