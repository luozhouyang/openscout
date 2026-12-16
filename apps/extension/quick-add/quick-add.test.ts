import { QuickCaptureRequestSchema, type QuickCaptureRequest } from '@product-scout/contracts';
import { beforeEach, expect, it } from 'vitest';
import { taskDefaults } from '../src/runtime/task/model.ts';

import type { TaskRecord } from '../src/host/storage/db.ts';
import { TaskStore } from '../src/host/storage/task-store.ts';
import { QuickAddService } from './quick-add.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const QUICK_ID = 'quick:9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b';

function quickId(index: number): string {
  return `quick:9f4c1a2b-3d4e-4f50-8a9b-${String(index).padStart(12, '0')}`;
}

function requestFor(index: number): QuickCaptureRequest {
  return QuickCaptureRequestSchema.parse({
    quickId: quickId(index),
    platform: 'etsy',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/listing/123',
    targetKind: 'listing',
  });
}

let store: TaskStore;

beforeEach(async () => {
  store = await TaskStore.open('quick-add-test');
  await store.clear();
});

async function seedUnsynced(count: number, withRequest = false): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const createdAt = new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString();
    const task: TaskRecord = {
      ...taskDefaults(),
      taskId: quickId(index),
      kind: 'quick',
      status: 'accepted',
      recordsCollected: 0,
      createdAt,
      updatedAt: createdAt,
      ...(withRequest ? { quickRequest: requestFor(index) } : {}),
    };
    await store.put(task);
  }
}

function service(overrides: Partial<ConstructorParameters<typeof QuickAddService>[0]> = {}) {
  const sent: QuickCaptureRequest[] = [];
  const toasts: string[] = [];
  const instance = new QuickAddService({
    store,
    send: (request) => sent.push(request),
    capability: () => ({ featuresSeen: true, features: ['collect.quick'] }),
    toast: async (_tabId, message) => {
      toasts.push(message);
    },
    now: () => NOW,
    createId: () => '9f4c1a2b-3d4e-4f50-8a9b-0c1d2e3f4a5b',
    ...overrides,
  });
  return { instance, sent, toasts };
}

it('persists a pending row before sending the desktop request', async () => {
  const { instance, sent, toasts } = service();
  await instance.add({
    tabId: 1,
    documentUrl: 'https://www.etsy.com/listing/123',
    pageTitle: 'Wall art',
  });

  expect(sent).toEqual([
    {
      quickId: QUICK_ID,
      platform: 'etsy',
      url: 'https://www.etsy.com/listing/123',
      pageUrl: 'https://www.etsy.com/listing/123',
      targetKind: 'listing',
      title: 'Wall art',
    },
  ]);
  expect(toasts.at(-1)).toBe('已提交桌面任务队列');
  const task = await store.get(QUICK_ID);
  expect(task).toMatchObject({
    kind: 'quick',
    status: 'accepted',
    syncedAt: undefined,
    sourceTabId: 1,
    recordsCollected: 0,
    quickRequest: sent[0],
  });
  expect(task?.quickPayload).toBeUndefined();
});

it('uses the cached card target and title on a search page', async () => {
  const { instance, sent } = service();
  await instance.add({
    tabId: 1,
    documentUrl: 'https://www.etsy.com/search?q=wall+art',
    cached: {
      url: 'https://www.etsy.com/listing/123?ref=share',
      capturedAt: Date.now(),
      title: 'Card title',
    },
    pageTitle: 'Search results',
  });

  expect(sent[0]).toMatchObject({
    platform: 'etsy',
    url: 'https://www.etsy.com/listing/123',
    pageUrl: 'https://www.etsy.com/search?q=wall+art',
    targetKind: 'card',
    title: 'Card title',
  });
});

it('resolves a right-clicked link target and trims the optional title', async () => {
  const { instance, sent } = service();
  await instance.add({
    tabId: 1,
    documentUrl: 'https://www.etsy.com/search?q=wall+art',
    linkUrl: 'https://www.etsy.com/listing/123?ref=card',
    pageTitle: '  Wall   art  ',
  });

  expect(sent[0]).toMatchObject({
    url: 'https://www.etsy.com/listing/123',
    targetKind: 'card',
    title: 'Wall art',
  });
});

it('does not send a request when the page URL is not a marketplace URL', async () => {
  const { instance, sent, toasts } = service();
  const tasksBefore = await store.count();

  await instance.add({
    tabId: 1,
    documentUrl: 'https://example.com/page',
    linkUrl: 'https://www.etsy.com/listing/123',
  });

  expect(sent).toHaveLength(0);
  expect(await store.count()).toBe(tasksBefore);
  expect(toasts.at(-1)).toBe('未识别到商品，请在商品卡片或详情页右键');
});

it('does not capture a quick add when the platform is disabled', async () => {
  const isPlatformEnabled = async () => false;
  const { instance, sent, toasts } = service({ isPlatformEnabled });
  const tasksBefore = await store.count();

  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  expect(sent).toHaveLength(0);
  expect(toasts.at(-1)).toBe('该平台未启用，请先在扩展面板中启用');
  expect(await store.count()).toBe(tasksBefore);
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
  await seedUnsynced(500, true);
  const { instance, sent, toasts } = service();
  const tasksBefore = await store.count();

  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });

  expect(toasts.at(-1)).toBe('待同步记录过多，请先连接桌面应用');
  expect(sent).toHaveLength(0);
  expect(await store.count()).toBe(tasksBefore);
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

it('replays only unsynced quick requests in batches', async () => {
  const { instance, sent } = service();
  await instance.add({ tabId: 1, documentUrl: 'https://www.etsy.com/listing/123' });
  await instance.replay(20);
  expect(sent).toHaveLength(2);
  expect(sent[1]?.quickId).toBe(QUICK_ID);
});

it('skips legacy rows without a quick request during replay', async () => {
  await seedUnsynced(1);
  const { instance, sent } = service();
  expect(await instance.replay(20)).toBe(0);
  expect(sent).toHaveLength(0);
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
    ...taskDefaults(),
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
