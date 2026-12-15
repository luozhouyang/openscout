import { describe, expect, it } from 'vitest';

import { CollectionFailureSchema } from './collection-failure.ts';
import { ResearchRetryInputSchema, ResearchTaskSchema, TaskStatusSchema } from '../index.ts';

describe('collection task contracts', () => {
  it('accepts retry_scheduled and blocked task statuses', () => {
    expect(TaskStatusSchema.parse('retry_scheduled')).toBe('retry_scheduled');
    expect(TaskStatusSchema.parse('blocked')).toBe('blocked');
  });

  it('validates structured failures and task summary fields', () => {
    const failure = CollectionFailureSchema.parse({
      code: 'CAPTCHA',
      kind: 'needs_user',
      message: 'Complete the captcha',
      stage: 'extracting',
      retryable: false,
      attempt: 1,
      platform: 'etsy',
    });
    const task = ResearchTaskSchema.parse({
      id: 't1',
      name: 'mug',
      status: 'blocked',
      input: { goal: 'mug', platforms: ['etsy'] },
      platforms: ['etsy'],
      progress: 0.5,
      createdAt: '2026-12-16T00:00:00.000Z',
      lastFailure: failure,
      lastStage: 'extracting',
      attemptCount: 1,
      nextAttemptAt: '2026-12-16T00:05:00.000Z',
    });
    expect(task.lastFailure?.code).toBe('CAPTCHA');
    expect(ResearchTaskSchema.safeParse({ ...task, attemptCount: -1 }).success).toBe(false);
  });

  it('accepts retry modes on the research.retry input', () => {
    expect(ResearchRetryInputSchema.parse({ id: 't1' })).toEqual({ id: 't1' });
    expect(ResearchRetryInputSchema.parse({ id: 't1', mode: 'rerun' })).toEqual({
      id: 't1',
      mode: 'rerun',
    });
    expect(ResearchRetryInputSchema.safeParse({ id: 't1', mode: 'restart' }).success).toBe(false);
  });
});
