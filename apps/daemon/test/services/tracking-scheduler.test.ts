import { describe, expect, it, vi } from 'vitest';
import { TrackingScheduler } from '../../src/services/tracking-scheduler.ts';

function harness(overrides: Record<string, unknown> = {}) {
  const tracking = {
    listDueProductIds: vi.fn(() => ['p1']),
    markWaitingForBrowser: vi.fn(),
    refresh: vi.fn(async () => ({ status: 'started' as const, taskId: 't1' })),
  };
  const deps = {
    tracking,
    isBrowserConnected: () => true,
    now: () => new Date('2026-12-15T00:00:00.000Z'),
    ...overrides,
  };
  const activeTracking = (overrides.tracking as typeof tracking | undefined) ?? tracking;
  return { scheduler: new TrackingScheduler(deps as never), tracking: activeTracking };
}

describe('TrackingScheduler', () => {
  it('does nothing when no product is due', async () => {
    const h = harness({
      tracking: {
        listDueProductIds: vi.fn(() => []),
        markWaitingForBrowser: vi.fn(),
        refresh: vi.fn(),
      },
    });
    await h.scheduler.tick();
    expect(h.tracking.refresh).not.toHaveBeenCalled();
  });

  it('refreshes at most one due product when the extension is connected', async () => {
    const h = harness({
      tracking: {
        listDueProductIds: vi.fn(() => ['p1', 'p2']),
        markWaitingForBrowser: vi.fn(),
        refresh: vi.fn(async () => ({ status: 'started' as const, taskId: 't1' })),
      },
    });
    await h.scheduler.tick();
    expect(h.tracking.refresh).toHaveBeenCalledTimes(1);
    expect(h.tracking.refresh).toHaveBeenCalledWith({ productId: 'p1' });
  });

  it('marks waiting_for_browser and defers without calling refresh when disconnected', async () => {
    const h = harness({ isBrowserConnected: () => false });
    await h.scheduler.tick();
    expect(h.tracking.refresh).not.toHaveBeenCalled();
    expect(h.tracking.markWaitingForBrowser).toHaveBeenCalledWith(
      'p1',
      new Date('2026-12-15T00:00:00.000Z'),
    );
  });

  it('does not overlap ticks and stops the interval on stop', async () => {
    vi.useFakeTimers();
    try {
      const h = harness();
      h.scheduler.start();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(h.tracking.refresh).toHaveBeenCalledTimes(1);
      h.scheduler.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(h.tracking.refresh).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not start a second tick while a refresh is still running', async () => {
    let release: (() => void) | undefined;
    const refresh = vi.fn(
      () =>
        new Promise<{ status: 'started'; taskId: string }>((resolve) => {
          release = () => {
            resolve({ status: 'started', taskId: 't1' });
          };
        }),
    );
    const h = harness({
      tracking: {
        listDueProductIds: vi.fn(() => ['p1']),
        markWaitingForBrowser: vi.fn(),
        refresh,
      },
    });
    const first = h.scheduler.tick();
    const second = h.scheduler.tick();
    await Promise.resolve();
    expect(refresh).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([first, second]);
  });
});
