import type { TrackingService } from '@product-scout/core';

export interface TrackingSchedulerDeps {
  tracking: Pick<TrackingService, 'listDueProductIds' | 'markWaitingForBrowser' | 'refresh'>;
  isBrowserConnected: () => boolean;
  /** Poll interval; defaults to 60 seconds. */
  intervalMs?: number;
  now?: () => Date;
}

/**
 * Periodic tracking refresher. Only one refresh can be in flight at a time and
 * nothing runs after stop(), so closing the desktop app stops all auto refresh.
 */
export class TrackingScheduler {
  private readonly intervalMs: number;
  private readonly now: () => Date;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight = false;

  constructor(private readonly deps: TrackingSchedulerDeps) {
    this.intervalMs = deps.intervalMs ?? 60_000;
    this.now = deps.now ?? (() => new Date());
  }

  start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => {
      void this.tick().catch(() => undefined);
    }, this.intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async tick(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const now = this.now();
      const due = this.deps.tracking.listDueProductIds(now);
      const productId = due[0];
      if (productId === undefined) return;
      if (!this.deps.isBrowserConnected()) {
        this.deps.tracking.markWaitingForBrowser(productId, now);
        return;
      }
      // 串行最多一个：refresh 把状态写 running，后续 tick 的 listDue 会跳过 running 行；
      // 失败/等待的退避与下一次时间由 TrackingService 写入 settings。
      await this.deps.tracking.refresh({ productId });
    } finally {
      this.inFlight = false;
    }
  }
}
