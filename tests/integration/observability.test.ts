import { type IpcChannel } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import { taskFailedEnvelope } from '../../apps/extension/src/runtime/task/dispatcher.ts';
import {
  IPC_ERROR_PREFIX,
  createIpcRouter,
  type IpcInvokeEvent,
} from '../../apps/desktop/src/main/ipc/router.ts';
import { createLogger, redactForLog } from '../../apps/desktop/src/main/logging/logger.ts';

const RENDERER_ROOT = '/app/out/renderer';
const FILE_EVENT: IpcInvokeEvent = {
  senderFrame: { url: `file://${RENDERER_ROOT}/index.html` },
};
const TIMESTAMP = '2026-12-07T00:00:00.000Z';

function memoryDestination(): { lines: string[]; write: (chunk: string) => boolean } {
  const lines: string[] = [];
  return {
    lines,
    write(chunk: string): boolean {
      lines.push(chunk);
      return true;
    },
  };
}

function loggerFor(destination: ReturnType<typeof memoryDestination>) {
  return createLogger({
    logsDir: '/tmp/product-intelligence-observability',
    level: 'debug',
    destination,
  });
}

function transportPayload(error: unknown): Record<string, unknown> {
  const message = error instanceof Error ? error.message : String(error);
  const index = message.indexOf(IPC_ERROR_PREFIX);
  expect(index).toBeGreaterThanOrEqual(0);
  return JSON.parse(message.slice(index + IPC_ERROR_PREFIX.length)) as Record<string, unknown>;
}

describe('observability error flow', () => {
  it('redacts secrets and full page content from log-safe values', () => {
    const value = redactForLog({
      apiKey: 'sk-input-secret',
      headers: { authorization: 'Bearer header-secret', cookie: 'session=secret' },
      page: { html: '<html>full page</html>', pageContent: 'entire page' },
      taskId: 'task-1',
    });

    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain('sk-input-secret');
    expect(serialized).not.toContain('header-secret');
    expect(serialized).not.toContain('session=secret');
    expect(serialized).not.toContain('full page');
    expect(serialized).not.toContain('entire page');
    expect(serialized).toContain('task-1');
  });

  it('logs handler failures with code/module/correlationId but not the input or stack', async () => {
    const destination = memoryDestination();
    const logger = loggerFor(destination);
    const router = createIpcRouter(
      {
        platforms: {
          list: () => [],
          setEnabled: () => {
            throw new AppError(
              'EXTRACTION_FAILED',
              'connector rejected Bearer raw-message-secret for sk-message-secret-1234',
              {
                retryable: true,
                context: {
                  taskId: 'task-1',
                  apiKey: 'sk-context-secret-1234',
                  nested: { cookie: 'session=context-secret' },
                },
              },
            );
          },
        },
      },
      { rendererRoot: RENDERER_ROOT, logger },
    );

    const input = { id: 'task-1', enabled: false };
    const error = await router
      .invoke('platforms.setEnabled', FILE_EVENT, input)
      .catch((caught: unknown) => caught);

    // Renderer-facing payload keeps its structured shape, but secrets are
    // redacted in both the message and nested context before they cross IPC.
    const payload = transportPayload(error);
    expect(payload).toEqual({
      code: 'EXTRACTION_FAILED',
      message: 'connector rejected Bearer [REDACTED] for [REDACTED]',
      retryable: true,
      context: {
        taskId: 'task-1',
        apiKey: '[REDACTED]',
        nested: { cookie: '[REDACTED]' },
      },
    });
    expect(JSON.stringify(payload)).not.toContain('raw-message-secret');
    expect(JSON.stringify(payload)).not.toContain('sk-message-secret-1234');

    const record = JSON.parse(destination.lines.join('')) as Record<string, unknown>;
    expect(record).toMatchObject({
      module: 'ipc',
      channel: 'platforms.setEnabled',
      errorCode: 'EXTRACTION_FAILED',
      retryable: true,
      correlationId: 'task-1',
      msg: 'ipc handler failed',
      level: 50,
    });
    expect(record['timestamp']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(JSON.stringify(record)).not.toContain('"input"');
    expect(JSON.stringify(record)).not.toContain('stack');
    expect(JSON.stringify(record)).not.toContain('enabled');
    expect(JSON.stringify(record)).not.toContain('connector rejected');
  });

  it('does not log untrusted-channel input payloads', async () => {
    const destination = memoryDestination();
    const logger = loggerFor(destination);
    const router = createIpcRouter({}, { rendererRoot: RENDERER_ROOT, logger });

    await expect(
      router.invoke('not.a.channel' as IpcChannel, FILE_EVENT, {
        apiKey: 'sk-input-secret',
        pageContent: '<html>full page</html>',
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });

    const line = destination.lines.join('');
    expect(line).not.toContain('sk-input-secret');
    expect(line).not.toContain('full page');
    expect(JSON.parse(line)).toMatchObject({
      module: 'ipc',
      channel: 'not.a.channel',
      errorCode: 'INVALID_INPUT',
      level: 40,
      msg: 'ipc handler rejected',
    });
  });

  it('carries a persisted task.failed errorCode on the event envelope', () => {
    const envelope = taskFailedEnvelope(
      {
        taskId: 'task-1',
        status: 'failed',
        recordsCollected: 3,
        error: 'page blocked',
        errorCode: 'EXTRACTION_FAILED',
        updatedAt: TIMESTAMP,
      },
      'page blocked',
      TIMESTAMP,
    );

    expect(envelope).toMatchObject({
      type: 'task.failed',
      correlationId: 'task-1',
      payload: {
        taskId: 'task-1',
        error: 'page blocked',
        errorCode: 'EXTRACTION_FAILED',
      },
    });
  });
});
