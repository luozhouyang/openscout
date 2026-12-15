import { afterEach, describe, expect, it, vi } from 'vitest';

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
  vi.useRealTimers();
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

  it('startTask resolves on task.accepted and forwards protocol fields', async () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      createId: () => 'message-start',
      now: () => new Date(ISO),
      acceptTimeoutMs: 200,
      defaultLeaseMs: 5_000,
    });
    gateways.push(gateway);

    const pending = gateway.startTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      mode: 'start',
      attemptId: 'attempt-1',
      leaseMs: 3_000,
      rerun: true,
      clearAttention: true,
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      type: 'collect.task',
      source: 'desktop',
      target: 'extension',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;
    expect(sent[0]?.payload).toMatchObject({
      taskId,
      mode: 'start',
      attemptId: 'attempt-1',
      leaseMs: 3_000,
      rerun: true,
      clearAttention: true,
    });

    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId,
        attemptId: 'attempt-1',
        acceptedAt: ISO,
      }),
    );

    await expect(pending).resolves.toEqual({
      taskId,
      attemptId: 'attempt-1',
      acceptedAt: ISO,
    });
    expect(gateway.pendingCount).toBe(1);

    gateway.handleEnvelope(makeEnvelope('completed-1', 'task.completed', { taskId }));
    expect(gateway.pendingCount).toBe(0);
  });

  it('generates default mode, attempt id and lease duration for startTask', async () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 4_000,
    });
    gateways.push(gateway);

    const pending = gateway.startTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
    });
    const payload = sent[0]?.payload as {
      taskId: string;
      mode: string;
      attemptId: string;
      leaseMs: number;
    };
    expect(payload.mode).toBe('start');
    expect(payload.attemptId).toMatch(/[0-9a-f-]{36}/);
    expect(payload.leaseMs).toBe(4_000);

    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId: payload.taskId,
        attemptId: payload.attemptId,
        acceptedAt: ISO,
      }),
    );
    await expect(pending).resolves.toEqual({
      taskId: payload.taskId,
      attemptId: payload.attemptId,
      acceptedAt: ISO,
    });
    gateway.handleEnvelope(makeEnvelope('completed-1', 'task.completed', { taskId: payload.taskId }));
  });

  it('treats duplicate task.accepted as idempotent while emitting each event', async () => {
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

    const pending = gateway.startTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-dup',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId,
        attemptId: 'attempt-dup',
        acceptedAt: ISO,
      }),
    );
    gateway.handleEnvelope(
      makeEnvelope('accepted-2', 'task.accepted', {
        taskId,
        attemptId: 'attempt-dup',
        acceptedAt: '2026-12-07T12:01:00.000Z',
      }),
    );

    await expect(pending).resolves.toEqual({
      taskId,
      attemptId: 'attempt-dup',
      acceptedAt: ISO,
    });
    expect(events.filter((event) => event.type === 'task.accepted')).toHaveLength(2);
    expect(gateway.pendingCount).toBe(1);
    gateway.handleEnvelope(makeEnvelope('completed-1', 'task.completed', { taskId }));
    expect(gateway.pendingCount).toBe(0);
  });

  it('refreshes the lease on task.heartbeat with fake timers', async () => {
    vi.useFakeTimers();
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 1_000,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.startTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-heartbeat',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId,
        attemptId: 'attempt-heartbeat',
        acceptedAt: new Date().toISOString(),
      }),
    );
    await expect(pending).resolves.toMatchObject({ taskId, attemptId: 'attempt-heartbeat' });

    await vi.advanceTimersByTimeAsync(700);
    gateway.handleEnvelope(
      makeEnvelope('heartbeat-1', 'task.heartbeat', {
        taskId,
        attemptId: 'attempt-heartbeat',
        at: new Date().toISOString(),
        phase: 'extracting',
        pageIndex: 1,
        recordsCollected: 5,
      }),
    );
    await vi.advanceTimersByTimeAsync(700);

    expect(gateway.pendingCount).toBe(1);
    expect(events.some((event) => event.type === 'task.failed')).toBe(false);
    gateway.handleEnvelope(makeEnvelope('completed-1', 'task.completed', { taskId }));
  });

  it('expires the lease with a retryable LEASE_EXPIRED event and sends collect.pause', async () => {
    vi.useFakeTimers();
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 500,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.startTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-lease',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId,
        attemptId: 'attempt-lease',
        acceptedAt: new Date().toISOString(),
      }),
    );
    await pending;

    await vi.advanceTimersByTimeAsync(500);

    expect(gateway.pendingCount).toBe(0);
    expect(events.at(-1)).toMatchObject({
      type: 'task.failed',
      taskId,
      errorCode: 'LEASE_EXPIRED',
      attemptId: 'attempt-lease',
      failure: {
        code: 'LEASE_EXPIRED',
        kind: 'transient',
        retryable: true,
      },
    });
    expect(
      sent.some(
        (message) => message.type === 'collect.pause' && message.correlationId === taskId,
      ),
    ).toBe(true);
  });

  it('rejects an in-flight completion promise when the lease expires', async () => {
    vi.useFakeTimers();
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 500,
    });
    gateways.push(gateway);

    const pending = gateway.sendTask({
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-complete',
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId,
        attemptId: 'attempt-complete',
        acceptedAt: new Date().toISOString(),
      }),
    );

    const rejection = expect(pending).rejects.toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      retryable: true,
      context: { taskId, failureCode: 'LEASE_EXPIRED' },
    });
    await vi.advanceTimersByTimeAsync(500);
    await rejection;
    expect(gateway.pendingCount).toBe(0);
  });

  it('emits a collect.result.ack envelope after a chunk is committed', async () => {
    const sent: MessageEnvelope[] = [];
    let counter = 0;
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      createId: () => `message-${++counter}`,
      now: () => new Date(ISO),
    });
    gateways.push(gateway);

    await gateway.ackResult({ taskId: 'task-42', pageIndex: 2, chunkIndex: 1 });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      id: 'message-1',
      version: '1',
      type: 'collect.result.ack',
      timestamp: ISO,
      source: 'desktop',
      target: 'extension',
      correlationId: 'task-42',
      payload: {
        taskId: 'task-42',
        pageIndex: 2,
        chunkIndex: 1,
        processedAt: ISO,
      },
    });

    await gateway.ackResult({
      taskId: 'task-42',
      pageIndex: 2,
      chunkIndex: 1,
      processedAt: '2026-12-07T12:05:00.000Z',
    });
    expect(sent[1]?.payload).toMatchObject({
      processedAt: '2026-12-07T12:05:00.000Z',
    });

    gateway.dispose();
    await expect(
      gateway.ackResult({ taskId: 'task-42', pageIndex: 2, chunkIndex: 1 }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('parses structured task.failed failures and re-emits optional fields', async () => {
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
    });
    const taskId = (sent[0]!.payload as { taskId: string }).taskId;
    gateway.handleEnvelope(makeEnvelope('accepted-1', 'task.accepted', { taskId }));

    const failure = {
      code: 'RATE_LIMITED',
      kind: 'rate_limited',
      message: 'slow down',
      stage: 'paging',
      retryable: true,
      retryAfterMs: 5_000,
      attempt: 2,
      pageIndex: 3,
      platform: 'etsy',
    };
    gateway.handleEnvelope(
      makeEnvelope('failed-1', 'task.failed', {
        taskId,
        error: 'slow down',
        errorCode: 'RATE_LIMITED',
        failure,
        attemptId: 'attempt-structured',
        checkpoint: 'page-2',
        retryAfterMs: 5_000,
      }),
    );

    await expect(pending).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
      message: 'slow down',
    });
    expect(events.at(-1)).toMatchObject({
      type: 'task.failed',
      taskId,
      failure,
      attemptId: 'attempt-structured',
      checkpoint: 'page-2',
      retryAfterMs: 5_000,
    });
  });

  it('emits a structured task.failed event when an accepted startTask disconnects', async () => {
    vi.useFakeTimers();
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 1_000,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.startTask({
      taskId: 'task-disconnect',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-disconnect',
    });
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId: 'task-disconnect',
        attemptId: 'attempt-disconnect',
        acceptedAt: ISO,
      }),
    );
    await expect(pending).resolves.toEqual({
      taskId: 'task-disconnect',
      attemptId: 'attempt-disconnect',
      acceptedAt: ISO,
    });
    expect(gateway.pendingCount).toBe(1);

    gateway.handleDisconnect();

    expect(gateway.pendingCount).toBe(0);
    const failures = events.filter((event) => event.type === 'task.failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      type: 'task.failed',
      taskId: 'task-disconnect',
      attemptId: 'attempt-disconnect',
      errorCode: 'BROWSER_DISCONNECTED',
      failure: {
        code: 'BROWSER_DISCONNECTED',
        kind: 'transient',
        retryable: true,
        attempt: 1,
        context: { taskId: 'task-disconnect', attemptId: 'attempt-disconnect' },
      },
    });

    // Neither a repeated disconnect nor the cleared lease timer emits again.
    gateway.handleDisconnect();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(events.filter((event) => event.type === 'task.failed')).toHaveLength(1);
  });

  it('rejects an accepted sendTask and emits task.failed on disconnect', async () => {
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
      taskId: 'task-complete-disconnect',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-complete-disconnect',
    });
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId: 'task-complete-disconnect',
        attemptId: 'attempt-complete-disconnect',
        acceptedAt: ISO,
      }),
    );

    gateway.handleDisconnect();

    await expect(pending).rejects.toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      retryable: true,
      message: 'Extension client disconnected',
    });
    expect(events.filter((event) => event.type === 'task.failed')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({
      type: 'task.failed',
      taskId: 'task-complete-disconnect',
      attemptId: 'attempt-complete-disconnect',
      failure: { code: 'BROWSER_DISCONNECTED', kind: 'transient', retryable: true },
    });
  });

  it('rejects a duplicate pending taskId without overwriting or hanging the first task', async () => {
    const sent: MessageEnvelope[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
    });
    gateways.push(gateway);

    const first = gateway.startTask({
      taskId: 'dup-task',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-1',
    });
    expect(sent).toHaveLength(1);

    await expect(
      gateway.startTask({
        taskId: 'dup-task',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=wallet',
        attemptId: 'attempt-2',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      gateway.sendTask({
        taskId: 'dup-task',
        platform: 'etsy',
        action: 'search',
        url: 'https://www.etsy.com/search?q=wallet',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    expect(sent).toHaveLength(1);
    expect(gateway.pendingCount).toBe(1);

    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId: 'dup-task',
        attemptId: 'attempt-1',
        acceptedAt: ISO,
      }),
    );
    await expect(first).resolves.toEqual({
      taskId: 'dup-task',
      attemptId: 'attempt-1',
      acceptedAt: ISO,
    });
    gateway.handleEnvelope(makeEnvelope('completed-1', 'task.completed', { taskId: 'dup-task' }));
    expect(gateway.pendingCount).toBe(0);
  });

  it('ignores heartbeat, failed and accepted events from a different attemptId', async () => {
    vi.useFakeTimers();
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 1_000,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.startTask({
      taskId: 'task-stale',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-current',
    });
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId: 'task-stale',
        attemptId: 'attempt-current',
        acceptedAt: new Date().toISOString(),
      }),
    );
    await expect(pending).resolves.toMatchObject({ attemptId: 'attempt-current' });

    gateway.handleEnvelope(
      makeEnvelope('accepted-stale', 'task.accepted', {
        taskId: 'task-stale',
        attemptId: 'attempt-old',
        acceptedAt: new Date().toISOString(),
      }),
    );
    expect(events.filter((event) => event.type === 'task.accepted')).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(700);
    gateway.handleEnvelope(
      makeEnvelope('heartbeat-stale', 'task.heartbeat', {
        taskId: 'task-stale',
        attemptId: 'attempt-old',
        at: new Date().toISOString(),
        phase: 'extracting',
        pageIndex: 1,
        recordsCollected: 5,
      }),
    );
    gateway.handleEnvelope(
      makeEnvelope('failed-stale', 'task.failed', {
        taskId: 'task-stale',
        attemptId: 'attempt-old',
        error: 'stale failure',
        errorCode: 'CAPTCHA',
      }),
    );
    expect(gateway.pendingCount).toBe(1);
    expect(events.some((event) => event.type === 'task.failed')).toBe(false);

    // The stale heartbeat did not refresh the lease, so the current attempt
    // still expires at the original deadline.
    await vi.advanceTimersByTimeAsync(400);
    expect(gateway.pendingCount).toBe(0);
    const failures = events.filter((event) => event.type === 'task.failed');
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({
      type: 'task.failed',
      taskId: 'task-stale',
      attemptId: 'attempt-current',
      errorCode: 'LEASE_EXPIRED',
      failure: { code: 'LEASE_EXPIRED', kind: 'transient', retryable: true },
    });
  });

  it('suppresses late terminal events after lease expiry', async () => {
    vi.useFakeTimers();
    const sent: MessageEnvelope[] = [];
    const events: CollectionEvent[] = [];
    const gateway = new ExtensionGateway({
      send: (message) => {
        sent.push(message);
      },
      acceptTimeoutMs: 200,
      defaultLeaseMs: 500,
    });
    gateways.push(gateway);
    gateway.onEvent((event) => events.push(event));

    const pending = gateway.startTask({
      taskId: 'task-late',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
      attemptId: 'attempt-late',
    });
    gateway.handleEnvelope(
      makeEnvelope('accepted-1', 'task.accepted', {
        taskId: 'task-late',
        attemptId: 'attempt-late',
        acceptedAt: new Date().toISOString(),
      }),
    );
    await pending;

    await vi.advanceTimersByTimeAsync(500);
    expect(events.filter((event) => event.type === 'task.failed')).toHaveLength(1);
    const eventCount = events.length;

    gateway.handleEnvelope(
      makeEnvelope('late-failed', 'task.failed', {
        taskId: 'task-late',
        attemptId: 'attempt-late',
        error: 'late failure',
        errorCode: 'CAPTCHA',
      }),
    );
    gateway.handleEnvelope(
      makeEnvelope('late-completed', 'task.completed', { taskId: 'task-late' }),
    );
    gateway.handleDisconnect();

    expect(gateway.pendingCount).toBe(0);
    expect(events).toHaveLength(eventCount);
  });

  it('attaches ACCEPT_TIMEOUT failure context for startTask and sendTask timeouts', async () => {
    vi.useFakeTimers();
    const gateway = new ExtensionGateway({
      send: () => undefined,
      acceptTimeoutMs: 100,
    });
    gateways.push(gateway);

    const start = gateway.startTask({
      taskId: 'timeout-start',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
    });
    const startRejection = expect(start).rejects.toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      retryable: true,
      context: { taskId: 'timeout-start', failureCode: 'ACCEPT_TIMEOUT' },
    });
    await vi.advanceTimersByTimeAsync(100);
    await startRejection;

    const complete = gateway.sendTask({
      taskId: 'timeout-complete',
      platform: 'etsy',
      action: 'search',
      url: 'https://www.etsy.com/search?q=wallet',
    });
    const completeRejection = expect(complete).rejects.toMatchObject({
      code: 'BROWSER_DISCONNECTED',
      retryable: true,
      context: { taskId: 'timeout-complete', failureCode: 'ACCEPT_TIMEOUT' },
    });
    await vi.advanceTimersByTimeAsync(100);
    await completeRejection;
  });
});
