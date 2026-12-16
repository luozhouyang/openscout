/**
 * Small bounded cache for replayable checkpoint responses.
 *
 * A scroll checkpoint (`scroll:<n>`) must be idempotent: if the background
 * re-sends it before the previous reply was persisted, the content script has
 * to return the same batch instead of advancing the collector. Entries are
 * evicted oldest-first so a long scroll session cannot grow without bound.
 */
export class CheckpointCache<T> {
  private readonly entries = new Map<string, T>();
  private readonly order: string[] = [];

  constructor(private readonly limit = 8) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new RangeError('CheckpointCache limit must be a positive integer');
    }
  }

  get(checkpoint: string): T | undefined {
    return this.entries.get(checkpoint);
  }

  set(checkpoint: string, value: T): void {
    if (this.entries.has(checkpoint)) {
      this.entries.set(checkpoint, value);
      return;
    }

    this.entries.set(checkpoint, value);
    this.order.push(checkpoint);
    while (this.order.length > this.limit) {
      const oldest = this.order.shift();
      if (oldest !== undefined) {
        this.entries.delete(oldest);
      }
    }
  }

  get size(): number {
    return this.entries.size;
  }
}
