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

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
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
  private emittedCount = 0;
  private done = false;

  constructor(
    private readonly options: ScrollCollectorOptions<T>,
    initial: readonly T[] = [],
  ) {
    for (const record of initial) {
      if (this.remember(record)) {
        this.emittedCount += 1;
      }
    }
  }

  /** Returns false when the record was already emitted/seen. */
  private remember(record: T): boolean {
    const key = this.options.keyOf(record);
    if (key === undefined) {
      return true;
    }
    if (this.seen.has(key)) {
      return false;
    }
    this.seen.add(key);
    return true;
  }

  async next(): Promise<ScrollBatch<T>> {
    if (
      this.done ||
      isAborted(this.options.signal) ||
      (this.options.maxItems !== undefined && this.emittedCount >= this.options.maxItems)
    ) {
      this.done = true;
      return { records: [], done: true };
    }

    await this.options.scroll();
    // The tab may have been paused/cancelled while the scroll was settling;
    // do not spend another extraction in that case.
    if (isAborted(this.options.signal)) {
      this.done = true;
      return { records: [], done: true };
    }
    this.step += 1;

    const result = await this.options.extract();
    const remaining =
      this.options.maxItems === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, this.options.maxItems - this.emittedCount);
    const fresh: T[] = [];
    for (const record of result.data) {
      if (!this.remember(record)) {
        continue;
      }
      // Remember records beyond the budget for de-duplication, but never
      // return more than the task's remaining allowance.
      if (fresh.length < remaining) {
        fresh.push(record);
        this.emittedCount += 1;
      }
    }

    this.idleSteps = fresh.length === 0 ? this.idleSteps + 1 : 0;
    this.done =
      result.done === true ||
      this.step >= (this.options.maxSteps ?? 20) ||
      (this.options.maxItems !== undefined && this.emittedCount >= this.options.maxItems) ||
      this.idleSteps >= (this.options.maxIdleSteps ?? 2);

    return {
      records: fresh,
      ...(this.done ? {} : { nextCursor: `scroll:${this.step + 1}` }),
      done: this.done,
    };
  }
}
