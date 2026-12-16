import type { ExtractionResult } from '@product-scout/contracts';

export interface SessionCollectorOptions<T> {
  document: Document;
  /** Results container to observe; defaults to the document body. */
  target?: Node | null | undefined;
  /** Resolves the container lazily so SPA re-renders can replace it. */
  resolveTarget?: (() => Node | null) | undefined;
  /** Re-reads the adapter for the current document; never scrolls or navigates. */
  extract: () => Promise<ExtractionResult<T>>;
  /** Stable identity used to emit each `platform + externalId` once. */
  keyOf: (record: T) => string | undefined;
  onBatch: (records: T[]) => void;
  onError?: ((error: unknown) => void) | undefined;
  debounceMs?: number | undefined;
  /** Upper bound between the first mutation and one extraction (default 2500ms). */
  maxWaitMs?: number | undefined;
  /** Retry interval while the results container has not rendered (default 500ms). */
  targetRetryMs?: number | undefined;
  /** Optional hard cap; reaching it disconnects the observer. */
  maxRecords?: number | undefined;
  /** Envelope batch cap; larger extractions are split before onBatch. */
  maxBatchSize?: number | undefined;
}

const DEFAULT_DEBOUNCE_MS = 600;
const DEFAULT_MAX_WAIT_MS = 2_500;
const DEFAULT_TARGET_RETRY_MS = 500;
const DEFAULT_BATCH_SIZE = 100;

/**
 * Accumulates records while the user browses the current search results.
 *
 * The collector observes only the supplied results container (or the current
 * document body) and re-runs the adapter on debounced mutations. It never
 * scrolls, clicks, navigates or reads another tab. Records are de-duplicated
 * by the caller's key before emission, and `pause` keeps the seen set so a
 * resumed session neither repeats nor loses cards.
 */
export class SessionCollector<T> {
  private readonly seen = new Set<string>();
  private observer: MutationObserver | null = null;
  private observedTarget: Node | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** First mutation since the last extraction, used for the max-wait bound. */
  private firstDirtyAt: number | null = null;
  private targetWaitStartedAt: number | null = null;
  private targetWarned = false;
  private running = false;
  private paused = false;
  private stopped = false;
  private dirty = false;
  private limitReached = false;
  private total = 0;

  constructor(private readonly options: SessionCollectorOptions<T>) {}

  get count(): number {
    return this.total;
  }

  get active(): boolean {
    return (this.observer !== null || this.retryTimer !== null) && !this.paused && !this.stopped;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  start(): void {
    if (this.stopped || this.observer !== null) {
      return;
    }
    this.paused = false;
    this.observe();
    this.schedule();
  }

  pause(): void {
    if (this.stopped || this.paused) {
      return;
    }
    this.paused = true;
    this.disconnect();
    this.clearRetry();
    this.clearTimer();
  }

  resume(): void {
    if (this.stopped || !this.paused) {
      return;
    }
    this.paused = false;
    this.observe();
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    this.paused = false;
    this.disconnect();
    this.clearRetry();
    this.clearTimer();
  }

  /** One extraction pass; exposed for tests and the initial observation. */
  async collectNow(): Promise<void> {
    if (this.stopped || this.paused || this.running || this.limitReached) {
      return;
    }

    this.running = true;
    this.dirty = false;
    this.firstDirtyAt = null;
    try {
      const result = await this.options.extract();
      // A stop/pause while the adapter was running must not emit late rows.
      if (this.stopped || this.paused) {
        return;
      }

      const maxRecords = this.options.maxRecords ?? Number.POSITIVE_INFINITY;
      const fresh: T[] = [];
      for (const record of result.data) {
        const key = this.options.keyOf(record);
        // Without an identity the record cannot be de-duplicated; adapters omit
        // such cards instead of repeating them on every mutation.
        if (key === undefined || this.seen.has(key)) {
          continue;
        }
        if (this.total + fresh.length >= maxRecords) {
          this.limitReached = true;
          break;
        }
        this.seen.add(key);
        fresh.push(record);
      }

      if (fresh.length === 0) {
        return;
      }

      this.total += fresh.length;
      const batchSize = Math.max(1, this.options.maxBatchSize ?? DEFAULT_BATCH_SIZE);
      for (let index = 0; index < fresh.length; index += batchSize) {
        this.options.onBatch(fresh.slice(index, index + batchSize));
      }
    } catch (error) {
      this.options.onError?.(error);
    } finally {
      this.running = false;
      if (!this.stopped) {
        if (this.limitReached) {
          this.disconnect();
        } else {
          // The container can be replaced by an SPA re-render within the same URL.
          if (this.observedTarget !== null && !this.observedTarget.isConnected) {
            this.disconnect();
            this.observe();
          }
          if (this.dirty) {
            this.schedule();
          }
        }
      }
    }
  }

  private observe(): void {
    if (this.observer !== null || this.stopped || this.paused) {
      return;
    }
    this.clearRetry();
    const target = this.resolveTarget();
    if (target === null) {
      // The known results container has not rendered yet. Wait for it instead
      // of widening observation to the whole document; the initial extraction
      // still runs so already-rendered cards are captured.
      this.targetWaitStartedAt ??= Date.now();
      if (!this.targetWarned && Date.now() - this.targetWaitStartedAt >= 10_000) {
        this.targetWarned = true;
        this.options.onError?.(
          new Error('The search results container has not rendered; waiting for it'),
        );
      }
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        this.observe();
      }, this.options.targetRetryMs ?? DEFAULT_TARGET_RETRY_MS);
      return;
    }
    this.targetWaitStartedAt = null;
    this.targetWarned = false;
    this.observer = new MutationObserver(() => {
      this.dirty = true;
      if (this.firstDirtyAt === null) {
        this.firstDirtyAt = Date.now();
      }
      this.schedule();
    });
    this.observedTarget = target;
    this.observer.observe(target, { childList: true, subtree: true });
  }

  private resolveTarget(): Node | null {
    if (this.options.resolveTarget !== undefined) {
      // A resolver owns the boundary: null means "not rendered yet", never
      // "observe the page body".
      return this.options.resolveTarget();
    }
    return (
      this.options.target ??
      this.options.document.body ??
      this.options.document.documentElement ??
      null
    );
  }

  private schedule(): void {
    if (this.stopped || this.paused || this.running) {
      return;
    }
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    const debounceMs = this.options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    const maxWaitMs = this.options.maxWaitMs ?? DEFAULT_MAX_WAIT_MS;
    const remaining =
      this.firstDirtyAt === null ? debounceMs : this.firstDirtyAt + maxWaitMs - Date.now();
    const wait = Math.max(0, Math.min(debounceMs, remaining));
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.collectNow();
    }, wait);
  }

  private disconnect(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.observedTarget = null;
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.firstDirtyAt = null;
  }
}
