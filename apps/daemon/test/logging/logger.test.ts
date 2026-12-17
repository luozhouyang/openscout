import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createLogger, redactForLog } from '../../src/logging/logger';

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

describe('redactForLog', () => {
  it('removes api keys, authorization headers, tokens and cookies', () => {
    const value = redactForLog({
      apiKey: 'sk-secret',
      headers: { authorization: 'Bearer secret', cookie: 'session=abc' },
      nested: { token: 'nested-token', password: 'hunter2' },
      safe: 'visible',
    });

    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain('sk-secret');
    expect(serialized).not.toContain('Bearer secret');
    expect(serialized).not.toContain('session=abc');
    expect(serialized).not.toContain('nested-token');
    expect(serialized).not.toContain('hunter2');
    expect(serialized).toContain('visible');
    expect(serialized).toContain('[REDACTED]');
  });

  it('redacts deeply nested credentials and raw page content', () => {
    const value = redactForLog({
      page: {
        html: '<html>full page</html>',
        pageContent: 'entire extracted page',
        body: 'secret body',
      },
      results: [{ apiKey: 'sk-in-array' }, { title: 'kept' }],
    });

    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain('full page');
    expect(serialized).not.toContain('entire extracted page');
    expect(serialized).not.toContain('secret body');
    expect(serialized).not.toContain('sk-in-array');
    expect(serialized).toContain('kept');
  });

  it('sanitizes Error instances to code, message and retryable without a stack', () => {
    const error = Object.assign(new Error('page blocked for https://secret.example'), {
      code: 'EXTRACTION_FAILED',
      retryable: true,
      apiKey: 'sk-error-secret',
    });

    const value = redactForLog({ err: error, safe: 'visible' });
    const serialized = JSON.stringify(value);

    expect(serialized).not.toContain('sk-error-secret');
    expect(serialized).not.toContain('at Object.');
    expect(serialized).toContain('EXTRACTION_FAILED');
    expect(value).toMatchObject({ err: { retryable: true } });
  });

  it('handles circular references without throwing', () => {
    const value: Record<string, unknown> = { safe: 'visible' };
    value.self = value;

    expect(() => redactForLog(value)).not.toThrow();
    expect(JSON.stringify(redactForLog(value))).toContain('[Circular]');
  });

  it('redacts case-insensitively but keeps tokenCount/sessionId/contentType visible', () => {
    const value = redactForLog({
      API_KEY: 'sk-upper-secret',
      Authorization: 'Bearer upper-secret',
      TokenCount: 5,
      SessionId: 'session-1',
      ContentType: 'application/json',
      pageText: 'page text secret',
      rawPage: 'raw page secret',
      markdown: 'markdown secret',
      safe: 'visible',
    });

    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain('sk-upper-secret');
    expect(serialized).not.toContain('upper-secret');
    expect(serialized).not.toContain('page text secret');
    expect(serialized).not.toContain('raw page secret');
    expect(serialized).not.toContain('markdown secret');
    expect(serialized).toContain('session-1');
    expect(serialized).toContain('application/json');
    expect(serialized).toContain('5');
    expect(serialized).toContain('visible');
  });

  it('redacts class instances, binary data, maps, sets, headers and URLs', () => {
    class SecretBox {
      apiKey = 'sk-class-secret';
      safe = 'class-visible';
    }

    const value = redactForLog({
      box: new SecretBox(),
      buffer: Buffer.from('sk-buffer-secret'),
      map: new Map([
        ['token', 'map-secret'],
        ['safe', 'map-visible'],
      ]),
      set: new Set(['sk-set-secret', 'set-visible']),
      headers: new Headers({
        authorization: 'Bearer header-secret',
        'x-safe': 'header-visible',
      }),
      url: new URL('https://user:pass@example.com/path?token=sk-url-secret#frag'),
    });

    const serialized = JSON.stringify(value);
    for (const secret of [
      'sk-class-secret',
      'sk-buffer-secret',
      'map-secret',
      'sk-set-secret',
      'header-secret',
      'sk-url-secret',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain('@example.com');
    expect(serialized).toContain('class-visible');
    expect(serialized).toContain('map-visible');
    expect(serialized).toContain('set-visible');
    expect(serialized).toContain('header-visible');
    expect(serialized).toContain('[Binary data:');
    expect(serialized).toContain('example.com/path');
  });
});

describe('createLogger', () => {
  it('writes ISO timestamps, no pid base and child logger fields', () => {
    const destination = memoryDestination();
    const logger = createLogger({
      logsDir: '/tmp/openscout-test',
      level: 'debug',
      destination,
    });

    const child = logger.child({
      module: 'ipc',
      taskId: 'task-1',
      connectorId: 'etsy',
      correlationId: 'corr-1',
      errorCode: 'EXTRACTION_FAILED',
    });
    child.error({ apiKey: 'sk-secret', nested: { token: 'token-value' } }, 'handler failed');

    const line = destination.lines.join('');
    expect(line).not.toContain('sk-secret');
    expect(line).not.toContain('token-value');

    const record = JSON.parse(line) as Record<string, unknown>;
    expect(record['timestamp']).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(record).not.toHaveProperty('pid');
    expect(record).not.toHaveProperty('hostname');
    expect(record).toMatchObject({
      module: 'ipc',
      taskId: 'task-1',
      connectorId: 'etsy',
      correlationId: 'corr-1',
      errorCode: 'EXTRACTION_FAILED',
      msg: 'handler failed',
    });
    expect(record['apiKey']).toBe('[REDACTED]');
    expect(record['nested']).toMatchObject({ token: '[REDACTED]' });
  });

  it('sanitizes logged errors and applies a module child logger', () => {
    const destination = memoryDestination();
    const logger = createLogger({
      logsDir: '/tmp/openscout-test',
      level: 'debug',
      module: 'collection',
      destination,
    });

    const error = Object.assign(new Error('Bearer abcdef123456'), {
      code: 'RATE_LIMITED',
      retryable: true,
    });
    logger.warn({ err: error }, 'connector failed');

    const record = JSON.parse(destination.lines.join('')) as Record<string, unknown>;
    expect(record['module']).toBe('collection');
    expect(record['err']).toMatchObject({
      code: 'RATE_LIMITED',
      retryable: true,
    });
    expect(JSON.stringify(record)).not.toContain('abcdef123456');
    expect(JSON.stringify(record)).not.toContain('at ');
  });

  it('redacts plain-string messages and interpolation arguments', () => {
    const destination = memoryDestination();
    const logger = createLogger({
      logsDir: '/tmp/openscout-test',
      level: 'debug',
      destination,
    });

    logger.info('plain sk-plain-secret-1234');
    logger.info('interpolated %s and %s', 'sk-interp-secret-1234', 'Bearer interp-secret');
    logger.info({ safe: 'visible' }, 'third %s', 'sk-third-secret-1234');

    const line = destination.lines.join('');
    expect(line).not.toContain('sk-plain-secret-1234');
    expect(line).not.toContain('sk-interp-secret-1234');
    expect(line).not.toContain('interp-secret');
    expect(line).not.toContain('sk-third-secret-1234');
    expect(line).toContain('[REDACTED]');
    expect(line).toContain('visible');
  });

  it('redacts top-level pino bindings as well as child fields', () => {
    const destination = memoryDestination();
    const logger = createLogger({
      logsDir: '/tmp/openscout-test',
      level: 'debug',
      destination,
    });

    logger.child({ module: 'ipc', token: 'sk-binding-secret' }).info('bound');

    const record = JSON.parse(destination.lines.join('')) as Record<string, unknown>;
    expect(record['module']).toBe('ipc');
    expect(record['token']).toBe('[REDACTED]');
    expect(JSON.stringify(record)).not.toContain('sk-binding-secret');
  });

  it('writes through the pino-roll daily transport when no destination is injected', async () => {
    const logsDir = mkdtempSync(join(tmpdir(), 'pi-log-'));
    try {
      const logger = createLogger({ logsDir, level: 'info' });
      logger.info({ safe: 'transport-visible' }, 'transport works');
      await new Promise<void>((resolve, reject) => {
        logger.flush((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
      });

      // pino-roll may create the daily file just after `flush` resolves, so
      // poll briefly instead of racing the transport's file creation.
      let logFile: string | undefined;
      let content = '';
      for (let attempt = 0; attempt < 50; attempt += 1) {
        logFile = readdirSync(logsDir).find((file) => file.endsWith('.log'));
        if (logFile !== undefined) {
          content = readFileSync(join(logsDir, logFile), 'utf8');
          if (content.includes('transport works')) {
            break;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(logFile).toBeDefined();
      expect(content).toContain('transport works');
      expect(content).toContain('transport-visible');
    } finally {
      rmSync(logsDir, { recursive: true, force: true });
    }
  });
});
