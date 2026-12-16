import { AppError } from '@product-scout/shared';

export interface WaitForElementsOptions {
  document?: Document;
  /** Defaults to the 15s budget from the collection contract. */
  timeoutMs?: number;
  /** Mutations are coalesced before the document is queried again. */
  debounceMs?: number;
  signal?: AbortSignal;
}

function matchesAny(document: Document, selectors: readonly string[]): boolean {
  for (const selector of selectors) {
    try {
      if (document.querySelector(selector) !== null) {
        return true;
      }
    } catch {
      // A malformed selector is a selector-map bug; the remaining candidates
      // still get a chance instead of failing the whole wait.
    }
  }
  return false;
}

/**
 * Resolves when at least one adapter target selector matches, or rejects with
 * `EXTRACTION_FAILED` after `timeoutMs`.
 *
 * Observation is read-only: a MutationObserver watches the document tree and
 * re-checks the selectors after a debounce. Infinite scroll and hydration keep
 * producing mutations, so the check deliberately stays cheap.
 */
export function waitForElements(
  selectors: readonly string[],
  options: WaitForElementsOptions = {},
): Promise<void> {
  const document_ = options.document ?? document;
  const timeoutMs = options.timeoutMs ?? 15_000;
  const debounceMs = options.debounceMs ?? 100;
  const signal = options.signal;

  if (selectors.length === 0 || matchesAny(document_, selectors)) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const timeoutTimer = setTimeout(() => {
      settle(
        new AppError(
          'EXTRACTION_FAILED',
          `Page did not render its target content within ${timeoutMs}ms`,
          {
            retryable: true,
            context: { selectors, timeoutMs },
          },
        ),
      );
    }, timeoutMs);

    const observer = new MutationObserver(() => {
      if (settled) {
        return;
      }
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!settled && matchesAny(document_, selectors)) {
          settle();
        }
      }, debounceMs);
    });

    const target = document_.documentElement ?? document_;
    observer.observe(target, { childList: true, subtree: true });

    function cleanup(): void {
      observer.disconnect();
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
      }
      clearTimeout(timeoutTimer);
      signal?.removeEventListener('abort', handleAbort);
    }

    function settle(error?: AppError): void {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      if (error === undefined) {
        resolve();
      } else {
        reject(error);
      }
    }

    function handleAbort(): void {
      settle(new AppError('TASK_CANCELLED', 'Waiting for page content was cancelled'));
    }

    signal?.addEventListener('abort', handleAbort, { once: true });
    if (signal?.aborted === true) {
      handleAbort();
    }
  });
}

export interface PageObserverOptions {
  /** Defaults to the document's root element. */
  target?: Node;
  document?: Document;
  /** Defaults to 250ms; enough to absorb hydration bursts. */
  debounceMs?: number;
  onMutation: (records: readonly MutationRecord[]) => void;
}

/**
 * Debounced MutationObserver for SPA re-renders and infinite scroll.
 *
 * `stop()` disconnects the observer and drops queued mutations, so callers can
 * tear it down with the content-script context without leaving timers behind.
 */
export class PageObserver {
  private readonly options: PageObserverOptions;
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: MutationRecord[] = [];

  constructor(options: PageObserverOptions) {
    this.options = options;
  }

  get observing(): boolean {
    return this.observer !== null;
  }

  start(): void {
    if (this.observer !== null) {
      return;
    }

    const document_ = this.options.document ?? document;
    const target = this.options.target ?? document_.documentElement ?? document_;
    if (target === null) {
      return;
    }

    const debounceMs = this.options.debounceMs ?? 250;
    this.observer = new MutationObserver((records) => {
      this.pending.push(...records);
      if (this.timer !== null) {
        clearTimeout(this.timer);
      }
      this.timer = setTimeout(() => {
        this.timer = null;
        const batch = this.pending;
        this.pending = [];
        this.options.onMutation(batch);
      }, debounceMs);
    });
    this.observer.observe(target, { childList: true, subtree: true });
  }

  stop(): void {
    this.observer?.disconnect();
    this.observer = null;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending = [];
  }
}
