import { describe, expect, it, vi } from 'vitest';

import { executeStep } from './executor.ts';

describe('executeStep', () => {
  it('retries a retryable failure', async () => {
    const handler = vi
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('rate limited'), { retryable: true }))
      .mockResolvedValue({ ok: true });

    const result = await executeStep({
      stepId: 'step-1',
      handler,
      maxRetries: 1,
      retryDelayMs: 0,
    });

    expect(handler).toHaveBeenCalledTimes(2);
    expect(result.ok).toBe(true);
  });

  it('does not retry a non-retryable failure', async () => {
    const handler = vi.fn().mockRejectedValue(new Error('invalid html'));
    const result = await executeStep({
      stepId: 'step-1',
      handler,
      maxRetries: 3,
      retryDelayMs: 0,
    });
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
  });

  it('exhausts retries for a persistent retryable failure', async () => {
    const handler = vi
      .fn()
      .mockRejectedValue(Object.assign(new Error('rate limited'), { retryable: true }));

    const result = await executeStep({
      stepId: 'step-2',
      handler,
      maxRetries: 2,
      retryDelayMs: 0,
    });

    expect(handler).toHaveBeenCalledTimes(3);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.attempts).toBe(3);
      expect(result.error.message).toBe('rate limited');
    }
  });

  it('returns the handler value, attempts and step id on success', async () => {
    const result = await executeStep({
      stepId: 'step-3',
      handler: async () => 42,
      maxRetries: 3,
      retryDelayMs: 0,
    });

    expect(result).toMatchObject({ ok: true, stepId: 'step-3', attempts: 1, value: 42 });
  });

  it('retries AppError marked retryable and stops on non-retryable AppError', async () => {
    const { AppError } = await import('@openscout/shared');
    const retryable = vi
      .fn()
      .mockRejectedValueOnce(new AppError('RATE_LIMITED', 'slow down', { retryable: true }))
      .mockResolvedValue('done');

    await expect(
      executeStep({
        stepId: 'step-4',
        handler: retryable,
        maxRetries: 1,
        retryDelayMs: 0,
      }),
    ).resolves.toMatchObject({ ok: true, attempts: 2, value: 'done' });

    const fatal = vi.fn().mockRejectedValue(new AppError('INVALID_DATA', 'bad payload'));
    const result = await executeStep({
      stepId: 'step-5',
      handler: fatal,
      maxRetries: 3,
      retryDelayMs: 0,
    });

    expect(fatal).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
  });
});
