import { describe, expect, it } from 'vitest';

import { createJitteredScroller, type JitteredScroller } from './scroll.ts';

interface FakeClock {
  now: () => number;
  sleep: (milliseconds: number) => Promise<void>;
  advance: (milliseconds: number) => void;
  sleeps: number[];
  time(): number;
}

function fakeClock(start = 0): FakeClock {
  let time = start;
  const sleeps: number[] = [];
  return {
    now: () => time,
    sleep: async (milliseconds: number) => {
      sleeps.push(milliseconds);
      time += milliseconds;
    },
    advance: (milliseconds: number) => {
      time += milliseconds;
    },
    sleeps,
    time: () => time,
  };
}

function samples(values: number[]): () => number {
  let index = 0;
  return () => {
    const value = values[Math.min(index, values.length - 1)] ?? 0;
    index += 1;
    return value;
  };
}

describe('createJitteredScroller jitter', () => {
  it('waits the configured jitter before every step and passes the outcome through', async () => {
    const clock = fakeClock();
    const scrolls: number[] = [];
    const scroller = createJitteredScroller({
      step: () => {
        scrolls.push(clock.time());
        return 'items';
      },
      minDelayMs: 2_000,
      maxDelayMs: 5_000,
      random: samples([0, 0.5, 1]),
      sleep: clock.sleep,
      now: clock.now,
    });

    await expect(scroller.step()).resolves.toBe('items');
    await expect(scroller.step()).resolves.toBe('items');
    await expect(scroller.step()).resolves.toBe('items');

    expect(clock.sleeps).toEqual([2_000, 3_500, 5_000]);
    expect(scrolls).toEqual([2_000, 5_500, 10_500]);
  });

  it('uses the 2–5 s defaults', async () => {
    for (const [sample, expected] of [
      [0, 2_000],
      [1, 5_000],
      [Number.NaN, 2_000],
      [-1, 2_000],
      [2, 5_000],
    ] as const) {
      const clock = fakeClock();
      const scroller = createJitteredScroller({
        random: () => sample,
        sleep: clock.sleep,
        now: clock.now,
      });

      await scroller.step();
      expect(clock.sleeps).toEqual([expected]);
    }
  });

  it('rejects negative or inverted bounds', () => {
    expect(() => createJitteredScroller({ minDelayMs: -1 })).toThrow(RangeError);
    expect(() => createJitteredScroller({ maxDelayMs: -1 })).toThrow(RangeError);
    expect(() => createJitteredScroller({ minDelayMs: Number.NaN })).toThrow(RangeError);
    expect(() => createJitteredScroller({ minDelayMs: 5_000, maxDelayMs: 2_000 })).toThrow(
      RangeError,
    );
  });

  it('defaults to a no-op scroll that reports empty', async () => {
    const clock = fakeClock();
    const scroller = createJitteredScroller({
      minDelayMs: 0,
      maxDelayMs: 0,
      random: () => 0,
      sleep: clock.sleep,
      now: clock.now,
    });

    await expect(scroller.step()).resolves.toBe('empty');
    expect(clock.sleeps).toEqual([]);
  });
});

describe('createJitteredScroller user pause', () => {
  it('pauses five seconds after user input and never scrolls during the pause', async () => {
    const clock = fakeClock();
    let pausedDuringScroll = true;
    const scroller: JitteredScroller = createJitteredScroller({
      step: () => {
        pausedDuringScroll = scroller.isPaused();
        expect(clock.time()).toBeGreaterThanOrEqual(5_000);
        return 'items';
      },
      minDelayMs: 2_000,
      maxDelayMs: 5_000,
      random: () => 0,
      sleep: clock.sleep,
      now: clock.now,
    });

    expect(scroller.isPaused()).toBe(false);
    scroller.pauseForUserInput();
    expect(scroller.isPaused()).toBe(true);

    await expect(scroller.step()).resolves.toBe('items');

    expect(pausedDuringScroll).toBe(false);
    expect(clock.sleeps).toEqual([5_000, 2_000]);
    expect(clock.time()).toBe(7_000);
    expect(scroller.isPaused()).toBe(false);
  });

  it('extends an active pause instead of shortening it', async () => {
    const clock = fakeClock();
    const scrolls: number[] = [];
    const scroller = createJitteredScroller({
      step: () => {
        scrolls.push(clock.time());
        return 'empty';
      },
      random: () => 0,
      sleep: clock.sleep,
      now: clock.now,
    });

    scroller.pauseForUserInput(1_000);
    clock.advance(800);
    scroller.pauseForUserInput(5_000);

    await scroller.step();

    // The second pause ends at 5,800 ms, then the 2,000 ms jitter runs.
    expect(clock.sleeps).toEqual([5_000, 2_000]);
    expect(scrolls).toEqual([7_800]);
  });

  it('waits when user input arrives during the jittered delay', async () => {
    const clock = fakeClock();
    const scrolls: number[] = [];
    let paused = false;
    let firstSleep = true;
    const scroller = createJitteredScroller({
      step: () => {
        scrolls.push(clock.time());
        return 'items';
      },
      minDelayMs: 2_000,
      maxDelayMs: 2_000,
      random: () => 0,
      sleep: async (milliseconds) => {
        await clock.sleep(milliseconds);
        if (firstSleep) {
          firstSleep = false;
          scroller.pauseForUserInput(3_000);
          paused = true;
        }
      },
      now: clock.now,
    });

    await scroller.step();

    expect(paused).toBe(true);
    // Jitter 2,000 ms, then the pause until 5,000 ms.
    expect(clock.sleeps).toEqual([2_000, 3_000]);
    expect(scrolls).toEqual([5_000]);
    expect(scroller.isPaused()).toBe(false);
  });

  it('ignores a zero-duration pause and resumes exactly when the pause expires', async () => {
    const clock = fakeClock(1_000);
    const scroller = createJitteredScroller({
      minDelayMs: 0,
      maxDelayMs: 0,
      random: () => 0,
      sleep: clock.sleep,
      now: clock.now,
    });

    scroller.pauseForUserInput(0);
    expect(scroller.isPaused()).toBe(false);

    scroller.pauseForUserInput(500);
    clock.advance(500);
    expect(scroller.isPaused()).toBe(false);
  });
});
