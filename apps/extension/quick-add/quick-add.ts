import {
  QUICK_ADD_FEATURE,
  QuickCollectPayloadSchema,
  parseMarketplaceListing,
  type CollectPlatform,
  type QuickCollectAckPayload,
  type QuickCollectPayload,
} from '@product-scout/contracts';

import type { ExtractionOutcome } from '../extractors/extraction-runtime';
import type { TaskRecord } from '../storage/db';
import type { ResultStore } from '../storage/result-store';
import type { TaskStore } from '../storage/task-store';
import { buildQuickCollectPayload, selectCardRecord } from './payload';
import type { QuickToastTone } from './toast';
import { resolveQuickTarget, type CachedTarget, type QuickTarget } from './target';

export interface QuickAddPorts {
  store: TaskStore;
  results: ResultStore;
  send(payload: QuickCollectPayload): void;
  capability(): { featuresSeen?: boolean | undefined; features?: string[] | undefined };
  extract(input: {
    tabId: number;
    target: QuickTarget;
    targetKind: 'listing' | 'card';
    /** Page URL/title from the tab, used if the content script is unreachable. */
    documentUrl?: string | undefined;
    pageTitle?: string | undefined;
  }): Promise<ExtractionOutcome>;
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
    const outcome = await this.ports.extract({
      tabId: input.tabId,
      target,
      targetKind,
      documentUrl: input.documentUrl,
      ...(input.pageTitle === undefined ? {} : { pageTitle: input.pageTitle }),
    });
    if (!outcome.ok) {
      await this.ports.toast(input.tabId, outcome.message, 'error');
      return;
    }

    const records =
      targetKind === 'card'
        ? [selectCardRecord(outcome.result.data, target.externalId)].filter(
            (value) => value !== undefined,
          )
        : outcome.result.data;

    if (records.length !== 1) {
      await this.ports.toast(
        input.tabId,
        targetKind === 'card'
          ? '未找到该商品卡片，请打开详情页再添加'
          : '未找到该商品详情，请刷新后重试',
        'error',
      );
      return;
    }

    let payload: QuickCollectPayload;
    try {
      const first = records[0] as { title?: unknown };
      payload = buildQuickCollectPayload({
        quickId: `quick:${this.createId()}`,
        target,
        action: targetKind === 'card' ? 'search' : 'listing_detail',
        targetKind,
        pageUrl: outcome.pageUrl,
        records,
        extractedAt: outcome.result.extractedAt,
        warnings: outcome.result.warnings,
        completeness: outcome.result.completeness,
        ...(typeof first.title === 'string' ? { title: first.title } : {}),
      });
    } catch (error) {
      // The toast stays human-readable; the worker console keeps the exact
      // schema issue so a future contract drift is diagnosable.
      console.warn('[quick-add] invalid payload', error);
      await this.ports.toast(input.tabId, '采集数据不完整，请重试', 'error');
      return;
    }

    const createdAt = this.now();
    const task: TaskRecord = {
      taskId: payload.quickId,
      kind: 'quick',
      status: 'completed',
      platform: payload.platform,
      action: payload.action,
      url: payload.url,
      ...(payload.title === undefined ? {} : { title: payload.title }),
      targetKind: payload.targetKind,
      completeness: payload.completeness,
      quickPayload: payload,
      recordsCollected: 1,
      resultCount: 1,
      sourceTabId: input.tabId,
      createdAt,
      updatedAt: createdAt,
      syncedAt: undefined,
    };
    await this.ports.store.put(task);
    await this.ports.results.ingest({
      taskId: payload.quickId,
      platform: payload.platform,
      pageUrl: payload.pageUrl,
      records: payload.records,
      extractedAt: payload.extractedAt,
      pageIndex: 0,
      chunkIndex: 0,
      warnings: payload.warnings,
    });
    this.ports.send(payload);
    await this.ports.toast(input.tabId, '已保存，正在同步', 'success');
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
      const payload = QuickCollectPayloadSchema.safeParse(task.quickPayload);
      if (!payload.success) {
        continue;
      }
      this.ports.send(payload.data);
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
      await this.ports.results.deleteByTask(task.taskId);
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
