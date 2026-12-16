import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PACING_POLICIES,
  PacingService,
  type PacingPolicy,
  type PacingState,
} from './pacing.ts';
import { buildCollectionFailure } from './task-failure.ts';

function createService(policyOverrides: Partial<PacingPolicy> = {}) {
  let current = new Date('2026-12-11T00:00:00.000Z');
  let state: Record<string, PacingState> = {};
  const sleeps: number[] = [];
  const service = new PacingService({
    load: async () => state,
    save: async (next) => {
      state = next;
    },
    now: () => current,
    random: () => 0.5,
    // The injected sleep advances the fake clock, so tests never wait.
    sleep: async (milliseconds) => {
      sleeps.push(milliseconds);
      current = new Date(current.getTime() + milliseconds);
    },
    policies: {
      etsy: {
        platform: 'etsy',
        minIntervalMs: 2_000,
        maxIntervalMs: 4_000,
        hourlyBudget: 2,
        dailyBudget: 10,
        cooldownMs: 60_000,
        maxConcurrent: 1,
        ...policyOverrides,
      },
    },
  });
  return {
    service,
    sleeps,
    advanceTo: (iso: string) => {
      current = new Date(iso);
    },
  };
}

describe('PacingService', () => {
  it('waits the jittered interval before the next request', async () => {
    const { service, sleeps, advanceTo } = createService();
    await service.wait('etsy');
    expect(sleeps).toEqual([]);

    advanceTo('2026-12-11T00:00:01.000Z');
    await service.wait('etsy');
    expect(sleeps).toEqual([2_000]);
  });

  it('blocks after the hourly budget is exhausted', async () => {
    const { service } = createService();
    await service.wait('etsy');
    await service.wait('etsy');
    await expect(service.wait('etsy')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('turns 429 into a shared cooldown', async () => {
    const { service } = createService();
    await service.recordFailure('etsy', 'RATE_LIMITED');
    await expect(service.wait('etsy')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    await expect(service.isBlocked('etsy')).resolves.toBe('RATE_LIMITED');
  });

  it('turns 503 into the same cooldown', async () => {
    const { service } = createService();
    await service.recordFailure('etsy', '503');
    await expect(service.isBlocked('etsy')).resolves.toBe('RATE_LIMITED');
  });

  it('clears a captcha pause only after the user confirms', async () => {
    const { service } = createService();
    await service.recordFailure('etsy', 'CAPTCHA');
    await expect(service.wait('etsy')).rejects.toMatchObject({ code: 'CAPTCHA' });
    await expect(service.isBlocked('etsy')).resolves.toBe('CAPTCHA');
    await service.clearRequiresUser('etsy');
    await expect(service.wait('etsy')).resolves.toBeUndefined();
    await expect(service.isBlocked('etsy')).resolves.toBeUndefined();
  });

  it('pauses on 403 until the user clears it', async () => {
    const { service } = createService();
    await service.recordFailure('etsy', 'FORBIDDEN');
    await expect(service.wait('etsy')).rejects.toMatchObject({ code: 'CAPTCHA' });
  });

  it('reports the remaining cooldown as retryAfterMs', async () => {
    const { service, advanceTo } = createService();
    await service.recordFailure('etsy', 'RATE_LIMITED');
    advanceTo('2026-12-11T00:00:15.000Z');

    await expect(service.wait('etsy')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      context: { platform: 'etsy', retryAfterMs: 45_000 },
    });
  });

  it('reports next UTC hour/day retryAfterMs when a budget is exhausted', async () => {
    const hourly = createService();
    await hourly.service.wait('etsy');
    hourly.advanceTo('2026-12-11T00:00:01.000Z');
    await hourly.service.wait('etsy');
    await expect(hourly.service.wait('etsy')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      context: { platform: 'etsy', budget: 'hourly', retryAfterMs: 3_597_000 },
    });

    const daily = createService({ dailyBudget: 1, hourlyBudget: 10 });
    await daily.service.wait('etsy');
    await expect(daily.service.wait('etsy')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      context: { platform: 'etsy', budget: 'daily', retryAfterMs: 86_400_000 },
    });
  });

  it('builds a structured rate_limited failure with retryAfterMs', async () => {
    const { service, advanceTo } = createService();
    await service.recordFailure('etsy', 'RATE_LIMITED');
    advanceTo('2026-12-11T00:00:15.000Z');

    let error: unknown;
    try {
      await service.wait('etsy');
    } catch (caught) {
      error = caught;
    }

    expect(buildCollectionFailure(error, { stage: 'pacing' })).toMatchObject({
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      retryable: true,
      retryAfterMs: 45_000,
      platform: 'etsy',
    });
  });

  it('lists persisted state per platform', async () => {
    const { service } = createService();
    await service.wait('etsy');
    await service.wait('temu');
    const states = await service.list();
    expect(states).toHaveLength(2);
    expect(states.find((state) => state.platform === 'etsy')?.hourlyUsed).toBe(1);
    expect(states.find((state) => state.platform === 'temu')?.hourlyUsed).toBe(1);
  });

  it('ships conservative defaults for etsy and temu', () => {
    expect(DEFAULT_PACING_POLICIES['etsy']).toMatchObject({
      platform: 'etsy',
      minIntervalMs: 2_000,
      maxIntervalMs: 5_000,
      maxConcurrent: 1,
    });
    expect(DEFAULT_PACING_POLICIES['temu']?.platform).toBe('temu');
    expect(DEFAULT_PACING_POLICIES['amazon']).toMatchObject({
      platform: 'amazon',
      minIntervalMs: 4_000,
      maxIntervalMs: 9_000,
      hourlyBudget: 15,
      dailyBudget: 60,
      cooldownMs: 30 * 60_000,
      maxConcurrent: 1,
    });
  });
});
