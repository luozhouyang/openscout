import { afterEach, describe, expect, it } from 'vitest';

import type {
  CollectionEvent,
  CollectResultPayload,
  MessageEnvelope,
} from '@product-scout/contracts';

import { ExtensionGateway, type CollectResult } from './gateway.ts';

const ISO = '2026-12-07T12:00:00.000Z';

function makeEnvelope(id: string, type: string, payload: Record<string, unknown>): MessageEnvelope {
  return {
    id,
    version: '1',
    timestamp: ISO,
    type,
    source: 'extension',
    target: 'desktop',
    payload,
  };
}

function resultPayload(
  taskId: string,
  chunkIndex: number,
  totalChunks: number,
  records: unknown[],
): CollectResultPayload {
  return {
    taskId,
    platform: 'etsy',
    pageUrl: 'https://www.etsy.com/listing/1',
    records,
    extractedAt: ISO,
    pageIndex: 0,
    chunkIndex,
    totalChunks,
    warnings: [],
  };
}

const gateways: ExtensionGateway[] = [];

afterEach(() => {
  gateways.splice(0).forEach((gateway) => gateway.dispose());
});

describe('ExtensionGateway', () => {
  it('sends a collect.task envelope and resolves accepted chunks once', async () => {
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      createId: () => 'message-1',
      now: () => new Date(ISO),
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.sendTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
    });

    expect(sent).toHaveLength(1);
    const taskEnvelope = sent[0]!;
    expect(taskEnvelope).toMatchObject({
      id: 'message-1',
      version: '1',
      type: 'collect.task',
      timestamp: ISO,
      source: 'desktop',
      target: 'extension',
    });
    const taskId = (taskEnvelope.payload as { taskId: string }).taskId;
    expect(taskId).toMatch(/[0-9a-f-]{36}/);

    gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId }));
    gateway.handleEnvelope(
      makeEnvelope('result-1', 'collect.result', resultPayload(taskId, 0, 2, [{ id: 'a' }])),
    );
    gateway.handleEnvelope(
      makeEnvelope('result-2', 'collect.result', resultPayload(taskId, 0, 2, [{ id: 'a' }])),
    );
    gateway.handleEnvelope(
      makeEnvelope('result-3', 'collect.result', resultPayload(taskId, 1, 2, [{ id: 'b' }])),
    );

    const result: CollectResult = await pending;
    expect(result.taskId).toBe(taskId);
    expect(result.records).toEqual([{ id: 'a' }, { id: 'b' }]);
    expect(result.chunkCount).toBe(2);
    expect(events.map((event) => event.type)).toEqual(['task.accepted']);
  });

  it('forwards maxPages on collect.task and omits it when undefined', async () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);

    const bounded = gateway.sendTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      maxPages: 2,
    });
    const boundedId = (sent[0]!.payload as { taskId: string }).taskId;
    expect(sent[0]?.payload).toMatchObject({ maxPages: 2 });
    gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId: boundedId }));
    gateway.handleEnvelope(
      makeEnvelope('result-1', 'collect.result', resultPayload(boundedId, 0, 1, [{ id: 'a' }])),
    );
    await bounded;

    const unbounded = gateway.sendTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
    });
    const unboundedId = (sent[1]!.payload as { taskId: string }).taskId;
    expect(sent[1]?.payload).not.toHaveProperty('maxPages');
    gateway.handleEnvelope(makeEnvelope('event-2', 'task.accepted', { taskId: unboundedId }));
    gateway.handleEnvelope(
      makeEnvelope('result-2', 'collect.result', resultPayload(unboundedId, 0, 1, [{ id: 'b' }])),
    );
    await unbounded;
  });

  it('waits for task.completed when results are not chunked', async () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);

    const pending = gateway.sendTask({
      platform: 'temu',
      action: 'listing_detail',
      url: 'https://www.temu.com/goods.html',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;

    gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId }));
    const payload = resultPayload(taskId, 0, 1, [{ id: 'only' }]);
    delete payload.chunkIndex;
    delete payload.totalChunks;
    gateway.handleEnvelope(makeEnvelope('result-1', 'collect.result', payload));

    let resolved = false;
    void pending.then(() => {
      resolved = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(resolved).toBe(false);

    gateway.handleEnvelope(makeEnvelope('event-2', 'task.completed', { taskId }));
    await expect(pending).resolves.toMatchObject({ records: [{ id: 'only' }] });
  });

  it('times out when the extension does not accept the task', async () => {
    const gateway = new ExtensionGateway({
      send: () => undefined,
      acceptTimeoutMs: 20,
    });
    gateways.push(gateway);

    await expect(
      gateway.sendTask({
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=wallet',
      }),
    ).rejects.toMatchObject({ code: 'BROWSER_DISCONNECTED', retryable: true });
  });

  it('maps task.failed to a retryable AppError and emits the event', async () => {
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.sendTask({
      platform: 'etsy',
      action: 'seller_detail',
      url: 'https://www.etsy.com/shop/example',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;

    gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId }));
    gateway.handleEnvelope(
      makeEnvelope('event-2', 'task.failed', { taskId, error: 'captcha required' }),
    );

    await expect(pending).rejects.toMatchObject({
      code: 'EXTRACTION_FAILED',
      retryable: true,
      message: 'captcha required',
    });
    expect(events.at(-1)).toEqual({ type: 'task.failed', taskId, error: 'captcha required' });
  });

  it('forwards clearAttention only when set', () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);

    void gateway
      .sendTask({
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=wallet',
        rerun: true,
        clearAttention: true,
      })
      .catch(() => undefined);
    void gateway
      .sendTask({
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=wallet',
      })
      .catch(() => undefined);

    expect(sent[0]?.payload).toMatchObject({ rerun: true, clearAttention: true });
    expect(sent[1]?.payload).not.toHaveProperty('clearAttention');
  });

  it('forwards errorCode and keeps anti-bot failures non-retryable', async () => {
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.sendTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      rerun: true,
    });
    expect(sent[0]?.payload).toMatchObject({ rerun: true });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;

    gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId }));
    gateway.handleEnvelope(
      makeEnvelope('event-2', 'task.failed', {
        taskId,
        error: 'rate limited',
        errorCode: 'RATE_LIMITED',
      }),
    );

    await expect(pending).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: false,
      message: 'rate limited',
    });
    expect(events.at(-1)).toMatchObject({
      type: 'task.failed',
      taskId,
      errorCode: 'RATE_LIMITED',
    });
  });

  it('treats anti-bot and auth mismatch codes as non-retryable extraction failures', async () => {
    for (const errorCode of ['CAPTCHA', 'FORBIDDEN', 'BLOCKED', 'AUTH_STATE_MISMATCH']) {
      const sent: MessageEnvelope[] = [];
      const gateway = new ExtensionGateway({
        send: (message) => {
          sent.push(message);
        },
        acceptTimeoutMs: 200,
      });
      gateways.push(gateway);

      const pending = gateway.sendTask({
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=wallet',
      });
      const taskId = (sent[0]!.payload as { taskId: string }).taskId;
      gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId }));
      gateway.handleEnvelope(
        makeEnvelope('event-2', 'task.failed', {
          taskId,
          error: 'blocked',
          errorCode,
        }),
      );

      await expect(pending).rejects.toMatchObject({
        code: 'EXTRACTION_FAILED',
        retryable: false,
      });
    }
  });

  it('rejects accepted tasks when the extension client disconnects', async () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);

    const pending = gateway.sendTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;

    gateway.handleEnvelope(makeEnvelope('event-1', 'task.accepted', { taskId }));
    expect(gateway.pendingCount).toBe(1);

    gateway.handleDisconnect();

    await expect(pending).rejects.toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      retryable: true,
      message: 'Extension client disconnected',
    });
    expect(gateway.pendingCount).toBe(0);
  });

  it('focuses the desktop window when the extension requests it', () => {
    const sent: MessageEnvelope[] = [];
    let focused = 0;
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      onFocusRequested: () => {
        focused += 1;
      },
    });
    gateways.push(gateway);

    gateway.handleEnvelope(makeEnvelope('focus-1', 'desktop.focus', {}));

    expect(focused).toBe(1);
    expect(sent).toHaveLength(0);
  });
});
