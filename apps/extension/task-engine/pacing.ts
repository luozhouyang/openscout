import { AppError } from '@product-scout/shared';

/**
 * Conservative per-platform request pacing.
 *
 * Automatic collection must pass through `wait()` before every page/scroll
 * batch. The service never bypasses a cooldown or requires-user pause; only a
 * user action (`clearRequiresUser`) resumes a blocked platform. It does not
 * rotate identities, proxies or accounts, and it reads no credentials.
 */
export interface PacingPolicy {
  platform: string;
  minIntervalMs: number;
  maxIntervalMs: number;
  hourlyBudget: number;
  dailyBudget: number;
  cooldownMs: number;
  maxConcurrent: 1;
}

export interface PacingState {
  platform: string;
  dayKey: string;
  hourKey: string;
  hourlyUsed: number;
  dailyUsed: number;
  lastRequestAt?: string;
  cooldownUntil?: string;
  requiresUser?: boolean;
}

export interface PacingStorage {
  load(): Promise<Record<string, PacingState>>;
  save(state: Record<string, PacingState>): Promise<void>;
}

export interface PacingServiceOptions {
  load: () => Promise<Record<string, PacingState>>;
  save: (state: Record<string, PacingState>) => Promise<void>;
  policies: Record<string, PacingPolicy>;
  now?: () => Date;
  random?: () => number;
  /** Injectable for tests; defaults to setTimeout. */
  sleep?: (milliseconds: number) => Promise<void>;
}

export const DEFAULT_PACING_POLICY: PacingPolicy = {
  platform: 'default',
  minIntervalMs: 2_000,
  maxIntervalMs: 5_000,
  hourlyBudget: 30,
  dailyBudget: 120,
  cooldownMs: 15 * 60_000,
  maxConcurrent: 1,
};

/** Phase 1 conservative starting points; tune from observed platform data. */
export const DEFAULT_PACING_POLICIES: Record<string, PacingPolicy> = {
  etsy: { ...DEFAULT_PACING_POLICY, platform: 'etsy' },
  temu: { ...DEFAULT_PACING_POLICY, platform: 'temu' },
  // Amazon challenges automated access more aggressively than the other two
  // marketplaces, so it gets a wider interval and a smaller budget.
  amazon: {
    ...DEFAULT_PACING_POLICY,
    platform: 'amazon',
    minIntervalMs: 4_000,
    maxIntervalMs: 9_000,
    hourlyBudget: 15,
    dailyBudget: 60,
    cooldownMs: 30 * 60_000,
  },
};

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function hourKey(date: Date): string {
  return date.toISOString().slice(0, 13);
}

const COOLDOWN_CODES: ReadonlySet<string> = new Set(['RATE_LIMITED', 'BLOCKED', '429', '503']);
const REQUIRES_USER_CODES: ReadonlySet<string> = new Set(['CAPTCHA', 'FORBIDDEN', '403']);

export class PacingService {
  private readonly now: () => Date;
  private readonly random: () => number;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private state: Record<string, PacingState> | null = null;

  constructor(private readonly options: PacingServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.random = options.random ?? (() => Math.random());
    this.sleep =
      options.sleep ??
      ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
  }

  private async current(): Promise<Record<string, PacingState>> {
    if (this.state === null) {
      this.state = await this.options.load();
    }
    return this.state;
  }

  private async read(platform: string): Promise<PacingState> {
    const state = await this.current();
    const date = this.now();
    const existing = state[platform];
    const base: PacingState = existing ?? {
      platform,
      dayKey: dayKey(date),
      hourKey: hourKey(date),
      hourlyUsed: 0,
      dailyUsed: 0,
    };
    const next: PacingState = {
      ...base,
      dayKey: dayKey(date),
      hourKey: hourKey(date),
      // Counters reset when their window rolls over; lastRequestAt and any
      // cooldown/user pause deliberately survive the reset.
      hourlyUsed:
        base.dayKey === dayKey(date) && base.hourKey === hourKey(date) ? base.hourlyUsed : 0,
      dailyUsed: base.dayKey === dayKey(date) ? base.dailyUsed : 0,
    };
    state[platform] = next;
    return next;
  }

  private async waitMs(milliseconds: number): Promise<void> {
    if (milliseconds <= 0) {
      return;
    }
    await this.sleep(milliseconds);
  }

  /** Reserves one request slot, waiting the jittered interval when needed. */
  async wait(platform: string): Promise<void> {
    // An unconfigured platform gets the conservative default rather than an
    // unthrottled request. Explicit policies always win.
    const policy = this.options.policies[platform] ?? DEFAULT_PACING_POLICY;
    const state = await this.read(platform);
    const now = this.now().getTime();

    if (state.requiresUser === true) {
      throw new AppError(
        'CAPTCHA',
        'The platform requires user attention before collection can continue',
        { retryable: false, context: { platform } },
      );
    }
    if (state.cooldownUntil !== undefined && Date.parse(state.cooldownUntil) > now) {
      const retryAfterMs = Math.max(1, Math.ceil(Date.parse(state.cooldownUntil) - now));
      throw new AppError('RATE_LIMITED', `Platform cooldown until ${state.cooldownUntil}`, {
        retryable: true,
        context: { platform, retryAfterMs },
      });
    }
    if (state.dailyUsed >= policy.dailyBudget) {
      const date = new Date(now);
      const nextDay = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() + 1,
      );
      const retryAfterMs = Math.max(0, nextDay - now);
      throw new AppError('RATE_LIMITED', `Request budget exhausted for ${platform}`, {
        retryable: true,
        context: { platform, budget: 'daily', retryAfterMs },
      });
    }
    if (state.hourlyUsed >= policy.hourlyBudget) {
      const date = new Date(now);
      const nextHour = Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate(),
        date.getUTCHours() + 1,
      );
      const retryAfterMs = Math.max(0, nextHour - now);
      throw new AppError('RATE_LIMITED', `Request budget exhausted for ${platform}`, {
        retryable: true,
        context: { platform, budget: 'hourly', retryAfterMs },
      });
    }

    const last = state.lastRequestAt === undefined ? 0 : Date.parse(state.lastRequestAt);
    const jitter =
      policy.minIntervalMs + this.random() * (policy.maxIntervalMs - policy.minIntervalMs);
    const waitMs = Math.max(0, last + jitter - now);
    await this.waitMs(waitMs);

    const afterWait = this.now();
    state.lastRequestAt = afterWait.toISOString();
    state.hourlyUsed += 1;
    state.dailyUsed += 1;
    await this.options.save(await this.current());
  }

  /**
   * Records a platform-level failure.
   *
   * 429/503 (and the extension's RATE_LIMITED/BLOCKED codes) start a shared
   * cooldown. 403/captcha (FORBIDDEN/CAPTCHA) pause the platform until the
   * user explicitly clears it.
   */
  async recordFailure(platform: string, code: string): Promise<void> {
    const policy = this.options.policies[platform] ?? DEFAULT_PACING_POLICY;
    const state = await this.read(platform);
    if (COOLDOWN_CODES.has(code)) {
      state.cooldownUntil = new Date(this.now().getTime() + policy.cooldownMs).toISOString();
    }
    if (REQUIRES_USER_CODES.has(code)) {
      state.requiresUser = true;
    }
    await this.options.save(await this.current());
  }

  /** Called after the user confirms a captcha/block has been handled. */
  async clearRequiresUser(platform: string): Promise<void> {
    const state = await this.read(platform);
    delete state.requiresUser;
    delete state.cooldownUntil;
    await this.options.save(await this.current());
  }

  async list(): Promise<PacingState[]> {
    return Object.values(await this.current());
  }

  /** Read-only check; does not consume budget or wait. */
  async isBlocked(platform: string): Promise<string | undefined> {
    const policy = this.options.policies[platform] ?? DEFAULT_PACING_POLICY;
    const state = await this.read(platform);
    if (state.requiresUser === true) {
      return 'CAPTCHA';
    }
    if (
      state.cooldownUntil !== undefined &&
      Date.parse(state.cooldownUntil) > this.now().getTime()
    ) {
      return 'RATE_LIMITED';
    }
    if (state.hourlyUsed >= policy.hourlyBudget || state.dailyUsed >= policy.dailyBudget) {
      return 'RATE_LIMITED';
    }
    return undefined;
  }
}
