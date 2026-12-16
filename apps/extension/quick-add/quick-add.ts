import {
  QUICK_ADD_FEATURE,
  QuickCaptureRequestSchema,
  parseMarketplaceListing,
  type CollectPlatform,
  type QuickCaptureRequest,
  type QuickCollectAckPayload,
} from '@product-scout/contracts';

import { taskDefaults, type TaskRecord } from '../src/runtime/task/model.ts';
import type { TaskStore } from '../src/host/storage/task-store.ts';
import type { QuickToastTone } from './toast';
import { resolveQuickTarget, type CachedTarget } from './target';

export interface QuickAddPorts {
  store: TaskStore;
  send(request: QuickCaptureRequest): void;
  capability(): { featuresSeen?: boolean | undefined; features?: string[] | undefined };
  toast(tabId: number, message: string, tone?: QuickToastTone): Promise<void>;
  /** Capture gate from the popup platform status list; absent means enabled. */
  isPlatformEnabled?: (platform: CollectPlatform) => Promise<boolean>;
  now?: () => string;
  createId?: () => string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Spec §10.3: refuse new local quick adds once this many rows await sync. */
const MAX_UNSYNCED_QUICK_ADDS = 500;

export class QuickAddService {
  private readonly now: () => string;
  private readonly createId: () => string;
  private readonly debounce = new Map<string, number>();

  constructor(private readonly ports: QuickAddPorts) {
    this.now = ports.now ?? (() => new Date().toISOString());
    this.createId = ports.createId ?? (() => crypto.randomUUID());
  }

  private canRun(): { ok: true } | { ok: false; message: string } {
    const capability = this.ports.capability();
    if (capability.featuresSeen !== true) {
      return { ok: false, message: '请先打开并连接桌面应用' };
    }
    if (capability.features?.includes(QUICK_ADD_FEATURE) !== true) {
      return { ok: false, message: '请升级桌面应用' };
    }
    return { ok: true };
  }

  async add(input: {
    tabId: number;
    linkUrl?: string;
    cached?: CachedTarget;
    documentUrl: string;
    pageTitle?: string | undefined;
  }): Promise<void> {
    const allowed = this.canRun();
    if (!allowed.ok) {
      await this.ports.toast(input.tabId, allowed.message, 'error');
      return;
    }

    if ((await this.unsyncedCount()) >= MAX_UNSYNCED_QUICK_ADDS) {
      await this.ports.toast(input.tabId, '待同步记录过多，请先连接桌面应用', 'error');
      return;
    }

    const target = resolveQuickTarget({
      ...(input.linkUrl === undefined ? {} : { linkUrl: input.linkUrl }),
      ...(input.cached === undefined ? {} : { cached: input.cached }),
      documentUrl: input.documentUrl,
      now: Date.now(),
    });
    if (target === undefined) {
      await this.ports.toast(input.tabId, '未识别到商品，请在商品卡片或详情页右键', 'error');
      return;
    }

    if (
      this.ports.isPlatformEnabled !== undefined &&
      !(await this.ports.isPlatformEnabled(target.platform))
    ) {
      await this.ports.toast(input.tabId, '该平台未启用，请先在扩展面板中启用', 'error');
      return;
    }

    const key = `${input.tabId}:${target.url}`;
    const last = this.debounce.get(key) ?? 0;
    if (Date.now() - last < 3_000) {
      return;
    }
    this.debounce.set(key, Date.now());

    const targetKind: 'listing' | 'card' =
      parseMarketplaceListing(input.documentUrl)?.externalId === target.externalId
        ? 'listing'
        : 'card';
    const rawTitle = input.cached?.title ?? input.pageTitle;
    const normalizedTitle =
      rawTitle === undefined ? undefined : rawTitle.replace(/\s+/gu, ' ').trim().slice(0, 500);
    const title =
      normalizedTitle === undefined || normalizedTitle.length === 0 ? undefined : normalizedTitle;

    let request: QuickCaptureRequest;
    try {
      request = QuickCaptureRequestSchema.parse({
        quickId: `quick:${this.createId()}`,
        platform: target.platform,
        url: target.url,
        pageUrl: input.documentUrl,
        targetKind,
        ...(title === undefined ? {} : { title }),
      });
    } catch (error) {
      // The toast stays human-readable; the worker console keeps the exact
      // schema issue so a future contract drift is diagnosable.
      console.warn('[quick-add] invalid request', error);
      await this.ports.toast(input.tabId, '未识别到商品，请在商品卡片或详情页右键', 'error');
      return;
    }

    const createdAt = this.now();
    const task: TaskRecord = {
      ...taskDefaults(),
      taskId: request.quickId,
      kind: 'quick',
      status: 'accepted',
      platform: request.platform,
      action: request.targetKind === 'card' ? 'search' : 'listing_detail',
      url: request.url,
      ...(request.title === undefined ? {} : { title: request.title }),
      targetKind: request.targetKind,
      quickRequest: request,
      sourceTabId: input.tabId,
      createdAt,
      updatedAt: createdAt,
      syncedAt: undefined,
    };
    await this.ports.store.put(task);
    this.ports.send(request);
    await this.ports.toast(input.tabId, '已提交桌面任务队列', 'success');
  }

  async handleAck(payload: QuickCollectAckPayload): Promise<void> {
    const task = await this.ports.store.get(payload.quickId);
    if (task === undefined || task.kind !== 'quick' || task.syncedAt !== undefined) {
      return;
    }
    const updatedAt = this.now();

    if (payload.status === 'accepted' || payload.retryable !== true) {
      await this.ports.store.update(payload.quickId, {
        syncedAt: updatedAt,
        updatedAt,
        ...(payload.status === 'accepted'
          ? { ackErrorCode: undefined, ackMessage: undefined }
          : { ackErrorCode: payload.errorCode, ackMessage: payload.message }),
      });
      if (task.sourceTabId !== undefined) {
        await this.ports.toast(
          task.sourceTabId,
          payload.status === 'accepted' ? '已加入 ProductScout' : '同步失败，请稍后重试',
          payload.status === 'accepted' ? 'success' : 'error',
        );
      }
      return;
    }

    const attempts = (task.replayAttempts ?? 0) + 1;
    if (attempts >= 5) {
      await this.ports.store.update(payload.quickId, {
        syncedAt: updatedAt,
        updatedAt,
        replayAttempts: attempts,
        ackErrorCode: 'RETRY_EXHAUSTED',
        ackMessage: payload.message ?? 'Quick add sync retries exhausted',
      });
      if (task.sourceTabId !== undefined) {
        await this.ports.toast(task.sourceTabId, '同步失败，请稍后重试', 'error');
      }
      return;
    }

    await this.ports.store.update(payload.quickId, {
      updatedAt,
      replayAttempts: attempts,
      ackErrorCode: payload.errorCode,
      ackMessage: payload.message,
    });
  }

  async replay(limit = 20): Promise<number> {
    const tasks = (await this.ports.store.list())
      .filter((task) => task.kind === 'quick' && task.syncedAt === undefined)
      .sort((left, right) => (left.createdAt ?? '').localeCompare(right.createdAt ?? ''))
      .slice(0, limit);

    let sent = 0;
    for (const task of tasks) {
      const request = QuickCaptureRequestSchema.safeParse(task.quickRequest);
      if (!request.success) {
        continue;
      }
      this.ports.send(request.data);
      sent += 1;
    }
    return sent;
  }

  async prune(): Promise<number> {
    const cutoff = new Date(Date.parse(this.now()) - 7 * DAY_MS).toISOString();
    const tasks = (await this.ports.store.list()).filter(
      (task) => task.kind === 'quick' && task.syncedAt !== undefined && task.syncedAt < cutoff,
    );

    for (const task of tasks) {
      await this.ports.store.delete(task.taskId);
    }
    return tasks.length;
  }

  async unsyncedCount(): Promise<number> {
    return (await this.ports.store.list()).filter(
      (task) => task.kind === 'quick' && task.syncedAt === undefined,
    ).length;
  }
}
