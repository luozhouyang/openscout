import type { ExtractionResult } from '../adapters/base/adapter';

export interface ScrollCollectorOptions<T> {
  /** Re-reads the adapter after a scroll step. */
  extract: () => Promise<ExtractionResult<T>>;
  /** Scrolls the results container (or window) and resolves once it settles. */
  scroll: () => Promise<void>;
  /** Stable identity used to return only records not seen in earlier steps. */
  keyOf: (record: T) => string | undefined;
  maxSteps?: number;
  maxItems?: number;
  maxIdleSteps?: number;
  signal?: AbortSignal;
}

export interface ScrollBatch<T> {
  records: T[];
  nextCursor?: string;
  done: boolean;
}

/**
 * Incremental same-document collector for infinite-scroll result lists.
 *
 * Callers seed it with the records already emitted by the initial snapshot so
 * the first batch only contains newly loaded cards. Each `next()` performs one
 * bounded scroll, re-runs the adapter, returns only fresh records, and stops
 * after `maxSteps`, `maxItems`, the adapter's `done`, an aborted signal or
 * enough consecutive idle steps.
 */
export class ScrollCollector<T> {
  private readonly seen = new Set<string>();
  private step = 0;
  private idleSteps = 0;
  private done = false;

  constructor(
    private readonly options: ScrollCollectorOptions<T>,
    initial: readonly T[] = [],
  ) {
    for (const record of initial) {
      this.remember(record);
    }
  }

  private remember(record: T): void {
    const key = this.options.keyOf(record);
    if (key !== undefined) {
      this.seen.add(key);
    }
  }

  async next(): Promise<ScrollBatch<T>> {
    if (this.done || this.options.signal?.aborted === true) {
      return { records: [], done: true };
    }

    await this.options.scroll();
    this.step += 1;

    const result = await this.options.extract();
    const fresh: T[] = [];
    for (const record of result.data) {
      const key = this.options.keyOf(record);
      if (key !== undefined && this.seen.has(key)) {
        continue;
      }
      this.remember(record);
      fresh.push(record);
    }

    this.idleSteps = fresh.length === 0 ? this.idleSteps + 1 : 0;
    this.done =
      result.done === true ||
      this.step >= (this.options.maxSteps ?? 20) ||
      this.seen.size >= (this.options.maxItems ?? Number.POSITIVE_INFINITY) ||
      this.idleSteps >= (this.options.maxIdleSteps ?? 2);

    return {
      records: fresh,
      ...(this.done ? {} : { nextCursor: `scroll:${this.step + 1}` }),
      done: this.done,
    };
  }
}
