import { AppError } from '@openscout/shared';

export interface RateLimiterOptions {
  requestsPerMinute: number;
  /** Injectable clock for tests. Defaults to `Date.now`. */
  now?: () => number;
}

interface Bucket {
  tokens: number;
  updatedAt: number;
}

/**
 * Per-server token bucket.
 *
 * `requestsPerMinute: 0` disables limiting (used for local, unmetered servers);
 * every other value refills continuously at `requestsPerMinute / 60_000`.
 */
export class RateLimiter {
  private readonly capacity: number;
  private readonly refillPerMs: number;
  private readonly now: () => number;
  private readonly buckets = new Map<string, Bucket>();

  constructor(options: RateLimiterOptions) {
    this.capacity = Math.max(0, Math.floor(options.requestsPerMinute));
    this.refillPerMs = this.capacity === 0 ? 0 : this.capacity / 60_000;
    this.now = options.now ?? (() => Date.now());
  }

  async acquire(serverId: string): Promise<void> {
    if (this.capacity === 0) {
      return;
    }

    const timestamp = this.now();
    const bucket = this.buckets.get(serverId) ?? { tokens: this.capacity, updatedAt: timestamp };
    const refilled = Math.min(
      this.capacity,
      bucket.tokens + Math.max(0, timestamp - bucket.updatedAt) * this.refillPerMs,
    );

    if (refilled < 1) {
      this.buckets.set(serverId, { tokens: refilled, updatedAt: timestamp });
      throw new AppError('MCP_RATE_LIMITED', `MCP server "${serverId}" exceeded its rate limit`, {
        retryable: true,
        context: { serverId, requestsPerMinute: this.capacity },
      });
    }

    this.buckets.set(serverId, { tokens: refilled - 1, updatedAt: timestamp });
  }
}
