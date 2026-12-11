import type { SessionCollectPayload } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';
import { describe, expect, it, vi } from 'vitest';

import type { TaskRecord } from './storage/db';
import {
  canSendSessionEnvelopes,
  collectionTabPolicy,
  deliverSessionPayload,
  pacingFailureCode,
  shouldReplayResults,
  shouldReplayTerminalTask,
  shouldSendTaskEnvelope,
} from './entrypoints/background';

describe('pacingFailureCode', () => {
  it('maps adapter captcha and challenge reasons to CAPTCHA', () => {
    const captcha = new AppError('EXTRACTION_FAILED', 'Etsy returned a blocked page', {
      retryable: true,
      context: { platform: 'etsy', reason: 'captcha' },
    });
    const challenge = new AppError('EXTRACTION_FAILED', 'Etsy returned an interstitial', {
      retryable: true,
      context: { platform: 'etsy', reason: 'challenge' },
    });

    expect(pacingFailureCode(captcha)).toBe('CAPTCHA');
    expect(pacingFailureCode(challenge)).toBe('CAPTCHA');
  });

  it('maps access-denied and forbidden reasons to FORBIDDEN', () => {
    expect(
      pacingFailureCode(
        new AppError('EXTRACTION_FAILED', 'Etsy returned 403', {
          context: { reason: 'access_denied' },
        }),
      ),
    ).toBe('FORBIDDEN');
    expect(
      pacingFailureCode(
        new AppError('EXTRACTION_FAILED', 'Temu page is blocked', {
          context: { reason: 'forbidden' },
        }),
      ),
    ).toBe('FORBIDDEN');
  });

  it('preserves explicit pacing codes over the page reason', () => {
    expect(
      pacingFailureCode({
        code: 'RATE_LIMITED',
        context: { reason: 'access_denied' },
      }),
    ).toBe('RATE_LIMITED');
    expect(pacingFailureCode({ code: 'CAPTCHA' })).toBe('CAPTCHA');
  });

  it('preserves a non-pacing code and returns empty when no code exists', () => {
    expect(pacingFailureCode({ code: 'AUTH_STATE_MISMATCH' })).toBe('AUTH_STATE_MISMATCH');
    expect(pacingFailureCode(new Error('plain failure'))).toBe('');
    expect(pacingFailureCode(undefined)).toBe('');
  });
});

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: 'task-1',
    status: 'completed',
    recordsCollected: 1,
    updatedAt: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

describe('localOnly envelope isolation', () => {
  it('suppresses every desktop task envelope for local scheduled tasks', () => {
    expect(shouldSendTaskEnvelope(task({ localOnly: true }))).toBe(false);
    expect(shouldSendTaskEnvelope(task({ localOnly: false }))).toBe(true);
    expect(shouldSendTaskEnvelope(task())).toBe(true);
  });

  it('skips local plans and quick adds during terminal replay', () => {
    expect(shouldReplayTerminalTask(task({ localOnly: true }))).toBe(false);
    expect(shouldReplayTerminalTask(task({ kind: 'quick' }))).toBe(false);
    expect(shouldReplayTerminalTask(task({ kind: 'session' }))).toBe(false);
    expect(shouldReplayTerminalTask(task({ status: 'failed' }))).toBe(true);
  });

  it('skips local, quick, session and cancelled tasks during result replay', () => {
    expect(shouldReplayResults(task({ localOnly: true }))).toBe(false);
    expect(shouldReplayResults(task({ kind: 'quick' }))).toBe(false);
    expect(shouldReplayResults(task({ kind: 'session' }))).toBe(false);
    expect(shouldReplayResults(task({ status: 'cancelled' }))).toBe(false);
    expect(shouldReplayResults(task({ status: 'failed' }))).toBe(true);
  });
});

describe('session capability gating', () => {
  const payload = {
    sessionId: 'session:00000000-0000-4000-8000-000000000000',
  } as unknown as SessionCollectPayload;

  it('requires a connected, ready desktop that advertised collect.session', () => {
    expect(canSendSessionEnvelopes({ status: 'connecting', featuresSeen: true })).toBe(false);
    expect(canSendSessionEnvelopes({ status: 'connected' })).toBe(false);
    expect(canSendSessionEnvelopes({ status: 'connected', featuresSeen: true, features: [] })).toBe(
      false,
    );
    expect(
      canSendSessionEnvelopes({
        status: 'connected',
        featuresSeen: true,
        features: ['collect.quick'],
      }),
    ).toBe(false);
    expect(
      canSendSessionEnvelopes({
        status: 'connected',
        featuresSeen: true,
        features: ['collect.session'],
      }),
    ).toBe(true);
  });

  it('never hands a session payload to the messenger before a positive ready', () => {
    const send = vi.fn();
    expect(deliverSessionPayload({ status: 'connected' }, send, payload)).toBe(false);
    expect(
      deliverSessionPayload(
        { status: 'connected', featuresSeen: true, features: [] },
        send,
        payload,
      ),
    ).toBe(false);
    expect(send).not.toHaveBeenCalled();

    expect(
      deliverSessionPayload(
        { status: 'connected', featuresSeen: true, features: ['collect.session'] },
        send,
        payload,
      ),
    ).toBe(true);
    expect(send).toHaveBeenCalledWith(payload);
  });
});

describe('collectionTabPolicy', () => {
  it('keeps manual tasks in the foreground', () => {
    expect(collectionTabPolicy(undefined)).toEqual({ active: true, focus: true });
  });

  it('opens scheduled tasks in an inactive tab without focusing it', () => {
    expect(collectionTabPolicy('schedule:00000000-0000-4000-8000-000000000001')).toEqual({
      active: false,
      focus: false,
    });
  });
});
