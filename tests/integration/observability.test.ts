import { describe, expect, it } from 'vitest';

import { taskFailedEnvelope } from '../../apps/extension/src/runtime/task/dispatcher.ts';
import { createLogger, redactForLog } from '../../apps/daemon/src/logging/logger.ts';

const TIMESTAMP = '2026-12-07T00:00:00.000Z';

describe('observability redaction', () => {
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

  it('creates a logger and carries task.failed errorCode on the envelope', () => {
    const logger = createLogger({ logsDir: '/tmp/openscout-observability', level: 'silent' });
    expect(logger).toBeDefined();
    const envelope = taskFailedEnvelope(
      {
        taskId: 'task-1',
        status: 'failed',
        recordsCollected: 3,
        error: 'page blocked',
        errorCode: 'EXTRACTION_FAILED',
        updatedAt: TIMESTAMP,
      } as never,
      'page blocked',
      TIMESTAMP,
    );
    expect(envelope).toMatchObject({
      type: 'task.failed',
      correlationId: 'task-1',
      payload: { taskId: 'task-1', error: 'page blocked', errorCode: 'EXTRACTION_FAILED' },
    });
  });
});
