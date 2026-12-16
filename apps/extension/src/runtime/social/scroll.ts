/**
 * Paced scroll stepping for user-assisted social capture.
 *
 * Every step waits a jittered interval before scrolling, and any user scroll,
 * click or key input pauses scrolling for a full five seconds. The module owns
 * only timing: it never touches the DOM, navigates or reads credentials.
 */

/** What one scroll revealed: newly rendered items, or nothing new. */
export type ScrollOutcome = 'items' | 'empty';

export interface JitteredScrollerOptions {
  /**
   * Performs the actual scroll and reports what the page yielded. Defaults to a
   * no-op that reports `empty`; production always injects the page scroll.
   */
  step?: () => ScrollOutcome | Promise<ScrollOutcome>;
  /** Lower jitter bound in milliseconds. Defaults to 2,000 (design §5.3). */
  minDelayMs?: number;
  /** Upper jitter bound in milliseconds. Defaults to 5,000 (design §5.3). */
  maxDelayMs?: number;
  /** Sample in [0, 1]; injectable for deterministic tests. */
  random?: () => number;
  /** Injectable timer; defaults to `setTimeout`. */
  sleep?: (milliseconds: number) => Promise<void>;
  /** Monotonic clock in milliseconds; defaults to `Date.now`. */
  now?: () => number;
}

export interface JitteredScroller {
  /**
   * Waits out any user pause plus a jittered 2–5 s interval, then performs one
   * scroll step. Never scrolls while paused.
   */
  step(): Promise<ScrollOutcome>;
  /**
   * Pauses scrolling after user input. Defaults to 5,000 ms; an active pause is
   * extended, never shortened.
   */
  pauseForUserInput(milliseconds?: number): void;
  /** True while the 5 s post-input pause has not elapsed yet. */
  isPaused(): boolean;
}

const DEFAULT_MIN_DELAY_MS = 2_000;
const DEFAULT_MAX_DELAY_MS = 5_000;
const DEFAULT_USER_PAUSE_MS = 5_000;

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

function delayBound(name: string, value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw new RangeError(`${name} must be a finite, non-negative number of milliseconds`);
  }
  return value;
}

/**
 * Creates the pacing controller shared by session capture and task scrolling.
 *
 * The injected `random` is clamped to [0, 1] and rounded to whole
 * milliseconds, so every delay lies in the inclusive
 * `[minDelayMs, maxDelayMs]` range even for a hostile sample.
 */
export function createJitteredScroller(options: JitteredScrollerOptions = {}): JitteredScroller {
  const minDelayMs = delayBound('minDelayMs', options.minDelayMs ?? DEFAULT_MIN_DELAY_MS);
  const maxDelayMs = delayBound('maxDelayMs', options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS);
  if (maxDelayMs < minDelayMs) {
    throw new RangeError('maxDelayMs must be greater than or equal to minDelayMs');
  }

  const random = options.random ?? (() => Math.random());
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const scrollStep = options.step ?? (() => 'empty' as const);

  let pausedUntil = 0;

  const pauseRemaining = (): number => Math.max(0, pausedUntil - now());

  const jitterDelay = (): number => {
    const sample = random();
    const unit = Number.isFinite(sample) ? Math.min(1, Math.max(0, sample)) : 0;
    return Math.round(minDelayMs + (maxDelayMs - minDelayMs) * unit);
  };

  const waitWhilePaused = async (): Promise<void> => {
    // A pause can be extended while sleeping, so re-read the clock each time.
    for (let remaining = pauseRemaining(); remaining > 0; remaining = pauseRemaining()) {
      await sleep(remaining);
    }
  };

  return {
    async step(): Promise<ScrollOutcome> {
      await waitWhilePaused();

      const jitter = jitterDelay();
      if (jitter > 0) {
        await sleep(jitter);
      }

      // User input may have arrived during the jittered wait; honor it before
      // touching the page.
      await waitWhilePaused();
      return scrollStep();
    },

    pauseForUserInput(milliseconds: number = DEFAULT_USER_PAUSE_MS): void {
      // A non-finite duration is a programming error; keep the safe default.
      const requested = Number.isFinite(milliseconds)
        ? Math.max(0, Math.floor(milliseconds))
        : DEFAULT_USER_PAUSE_MS;
      if (requested <= 0) {
        return;
      }
      // Extending an active pause is safe; shortening it is not.
      pausedUntil = Math.max(pausedUntil, now() + requested);
    },

    isPaused(): boolean {
      return pauseRemaining() > 0;
    },
  };
}
