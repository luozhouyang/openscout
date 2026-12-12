import type { QuickCollectPayload } from '@product-scout/contracts';
import { beforeEach, expect, it, vi } from 'vitest';

import type { ExtractionOutcome } from '../extractors/extraction-runtime';
import type { TaskRecord } from '../storage/db';
import { ResultStore } from '../storage/result-store';
import { TaskStore } from '../storage/task-store';
import { buildQuickCollectPayload } from './payload.ts';
import { QuickAddService } from './quick-add.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';

function record() {
  return {
    platform: 'etsy',
    externalId: '123',
    title: 'Wall art',
    url: 'https://www.etsy.com/listing/123',
    images: [],
  };
}

function outcome(): ExtractionOutcome {
  return {
    ok: true as const,
    page: {
      platform: 'etsy',
      url: 'https://www.etsy.com/listing/123',
      pageType: 'listing',
      detectedAt: NOW,
    },
    action: 'listing_detail' as const,
    pageUrl: 'https://www.etsy.com/listing/123?ref=share',
    durationMs: 10,
    result: {
      data: [record()],
      sourceUrl: 'https://www.etsy.com/listing/123?ref=share',
      extractedAt: NOW,
      completeness: 0.9,
      warnings: [],
    },
  } as unknown as ExtractionOutcome;
}

function quickId(index: number): string {
  return `quick:9f4c1a2b-3d4e-4f50-8a9b-${String(index).padStart(12, '0')}`;
}

function payloadFor(index: number) {
  return buildQuickCollectPayload({
    quickId: quickId(index),
    target: { platform: 'etsy', url: 'https://www.etsy.com/listing/123', externalId: '123' },
    action: 'listing_detail',
    targetKind: 'listing',
    pageUrl: 'https://www.etsy.com/listing/123',
    records: [record()],
    extractedAt: NOW,
    warnings: [],
    completeness: 0.9,
  });
}

let store: TaskStore;
let results: ResultStore;

beforeEach(async () => {
  store = await TaskStore.open('quick-add-test');
  results = await ResultStore.open('quick-add-test');
  await store.clear();
});

async function seedUnsynced(count: number, withPayload = false): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const createdAt = new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString();
    const task: TaskRecord = {
      taskId: quickId(index),
      kind: 'quick',
      status: 'completed',
      recordsCollected: 0,
      createdAt,
      updatedAt: createdAt,
      ...(withPayload ? { quickPayload: payloadFor(index) } : {}),
    };
    await store.put(task);
  }
}

function service(overrides: Partial<ConstructorParameters<typeof QuickAddService>[0]> = {}) {
  const sent: QuickCollectPayload[] = [];
  const toasts: string[] = [];
  const instance = new QuickAddService({
    store,
    results,
    send: (payload) => sent.push(payload),
    capability: () => ({ featuresSeen: true, features: ['collect.quick'] }),
    extract: async () => outcome(),
    toast: async (_tabId, message) => {
      toasts.push(message);
    },
    now: () => NOW,
    createId: () => '9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
    ...overrides,
  });
  return { instance, sent, toasts };
}

it('persists before sending and reports a local save', async () => {
  const { instance, sent, toasts } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  expect(sent).toHaveLength(1);
  expect(toasts.at(-1)).toBe('已保存，正在同步');
  const task = await store.get(QUICK_ID);
  expect(task).toMatchObject({
    kind: 'quick',
    status: 'completed',
    syncedAt: undefined,
    sourceTabId: 1,
  });
  expect(await results.listByTask(QUICK_ID)).toHaveLength(1);
});

it('does not capture a quick add when the platform is disabled', async () => {
  const extract = vi.fn(async () => outcome());
  const isPlatformEnabled = vi.fn(async () => false);
  const { instance, sent, toasts } = service({ extract, isPlatformEnabled });
  const tasksBefore = await store.count();

  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  expect(isPlatformEnabled).toHaveBeenCalledWith('etsy');
  expect(extract).not.toHaveBeenCalled();
  expect(sent).toHaveLength(0);
  expect(toasts.at(-1)).toBe('该平台未启用，请先在扩展面板中启用');
  expect(await store.count()).toBe(tasksBefore);
  expect(await results.count()).toBe(0);
});

it('uses a listing-specific message when a detail extraction returns no record', async () => {
  const { instance, sent, toasts } = service({
    extract: async () => {
      const base = outcome();
      return { ...base, result: { ...base.result, data: [] } } as ExtractionOutcome;
    },
  });

  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  expect(toasts.at(-1)).toBe('未找到该商品详情，请刷新后重试');
  expect(sent).toHaveLength(0);
});

it('does nothing when capability is unknown', async () => {
  const { instance, sent, toasts } = service({
    capability: () => ({ featuresSeen: false }),
  });
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  expect(sent).toHaveLength(0);
  expect(toasts.at(-1)).toBe('请先打开并连接桌面应用');
});

it('does nothing when the desktop is known incapable', async () => {
  const { instance, sent, toasts } = service({
    capability: () => ({ featuresSeen: true, features: [] }),
  });
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  expect(sent).toHaveLength(0);
  expect(toasts.at(-1)).toBe('请升级桌面应用');
});

it('blocks new adds once 500 quick rows are unsynced', async () => {
  await seedUnsynced(500);
  const extract = vi.fn(async () => outcome());
  const { instance, sent, toasts } = service({ extract });
  const tasksBefore = await store.count();

  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  expect(toasts.at(-1)).toBe('待同步记录过多，请先连接桌面应用');
  expect(sent).toHaveLength(0);
  expect(extract).not.toHaveBeenCalled();
  expect(await store.count()).toBe(tasksBefore);
  expect(await results.count()).toBe(0);
});

it('settles on an accepted ack and updates the toast', async () => {
  const { instance, toasts } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  await instance.handleAck({ quickId: QUICK_ID, status: 'accepted', retryable: false });
  expect((await store.get(QUICK_ID))?.syncedAt).toBe(NOW);
  expect(toasts.at(-1)).toBe('已加入 ProductScout');
});

it('keeps a retryable rejection unsynced', async () => {
  const { instance } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  await instance.handleAck({
    quickId: QUICK_ID,
    status: 'rejected',
    retryable: true,
    errorCode: 'RATE_LIMITED',
  });
  const task = await store.get(QUICK_ID);
  expect(task?.syncedAt).toBeUndefined();
  expect(task?.replayAttempts).toBe(1);
});

it('stops retrying after five retryable rejections', async () => {
  const { instance, toasts } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await instance.handleAck({
      quickId: QUICK_ID,
      status: 'rejected',
      retryable: true,
      errorCode: 'RATE_LIMITED',
    });
  }

  const task = await store.get(QUICK_ID);
  expect(task?.syncedAt).toBe(NOW);
  expect(task?.replayAttempts).toBe(5);
  expect(task?.ackErrorCode).toBe('RETRY_EXHAUSTED');
  expect(toasts.at(-1)).toBe('同步失败，请稍后重试');
});

it('clears a transient ack error when a later ack is accepted', async () => {
  const { instance } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  await instance.handleAck({
    quickId: QUICK_ID,
    status: 'rejected',
    retryable: true,
    errorCode: 'RATE_LIMITED',
    message: 'slow down',
  });
  await instance.handleAck({ quickId: QUICK_ID, status: 'accepted', retryable: false });

  const task = await store.get(QUICK_ID);
  expect(task?.syncedAt).toBe(NOW);
  expect(task?.ackErrorCode).toBeUndefined();
  expect(task?.ackMessage).toBeUndefined();
});

it('replays only unsynced quick payloads in batches', async () => {
  const { instance, sent } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  await instance.replay(20);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.quickId).toBe(QUICK_ID);
});

it('sends at most limit rows on replay', async () => {
  await seedUnsynced(25, true);
  const { instance, sent } = service();

  expect(await instance.replay(20)).toBe(20);
  expect(sent).toHaveLength(20);
});

it('prunes synced quick rows older than seven days', async () => {
  const { instance } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  await instance.handleAck({ quickId: QUICK_ID, status: 'accepted', retryable: false });
  const task = await store.get(QUICK_ID);
  await store.put({
    ...task!,
    createdAt: '2026-11-01T00:00:00.000Z',
    syncedAt: '2026-11-01T00:00:00.000Z',
  });

  expect(await instance.prune()).toBe(1);
  expect(await store.get(QUICK_ID)).toBeUndefined();
});

it('never prunes an unsynced quick row', async () => {
  await seedUnsynced(1);
  const { instance } = service();

  expect(await instance.prune()).toBe(0);
  const task = await store.get(quickId(0));
  expect(task).toBeDefined();
  expect(task?.syncedAt).toBeUndefined();
});
