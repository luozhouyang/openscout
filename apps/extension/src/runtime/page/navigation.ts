/** Receives every observed URL transition, newest first after the fact. */
export type NavigationListener = (url: string, previousUrl: string) => void;

export interface NavigationWatcherOptions {
  /** URL poll interval. SPA routers do not emit popstate for `pushState`. */
  intervalMs?: number;
  /** URL source; overridable for tests and non-window contexts. */
  getCurrentUrl?: () => string;
  /** Event target; defaults to `window`. */
  eventTarget?: Pick<Window, 'addEventListener' | 'removeEventListener'>;
}

const DEFAULT_INTERVAL_MS = 500;

/**
 * Watches SPA route changes without monkey-patching `history`.
 *
 * Two independent signals are combined: the browser's `popstate` event and a
 * lightweight URL comparison on a timer. The timer is what catches
 * `history.pushState`/`replaceState`, which deliberately do not fire
 * `popstate`. Observing the URL keeps the extension compatible with the page
 * and avoids replacing methods the site owns.
 */
export class NavigationWatcher {
  private readonly intervalMs: number;
  private readonly getCurrentUrl: () => string;
  private readonly eventTarget: Pick<Window, 'addEventListener' | 'removeEventListener'>;
  private readonly listeners = new Set<NavigationListener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastUrl: string;

  constructor(options: NavigationWatcherOptions = {}) {
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
    this.getCurrentUrl = options.getCurrentUrl ?? (() => window.location.href);
    this.eventTarget = options.eventTarget ?? window;
    this.lastUrl = this.getCurrentUrl();
  }

  /**
   * Subscribes to URL changes and returns an unsubscribe function.
   *
   * The watcher must be started separately; registering a listener never
   * allocates a timer on its own.
   */
  onChange(listener: NavigationListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get currentUrl(): string {
    return this.getCurrentUrl();
  }

  start(): void {
    if (this.timer !== null) {
      return;
    }

    // Re-baseline on start so a URL change between construction and start is
    // not reported as a navigation caused by the page.
    this.lastUrl = this.getCurrentUrl();
    this.eventTarget.addEventListener('popstate', this.handlePopState);
    this.timer = setInterval(this.handleTick, this.intervalMs);
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.eventTarget.removeEventListener('popstate', this.handlePopState);
  }

  /**
   * Compares the current URL with the last observed one.
   *
   * Returns `true` when listeners were notified. A throwing listener cannot
   * prevent the remaining listeners from seeing the transition.
   */
  check(): boolean {
    const url = this.getCurrentUrl();
    if (url === this.lastUrl) {
      return false;
    }

    const previousUrl = this.lastUrl;
    this.lastUrl = url;
    for (const listener of [...this.listeners]) {
      try {
        listener(url, previousUrl);
      } catch (error) {
        console.error('[navigation] listener failed', error);
      }
    }
    return true;
  }

  private readonly handlePopState = (): void => {
    this.check();
  };

  private readonly handleTick = (): void => {
    this.check();
  };
}
