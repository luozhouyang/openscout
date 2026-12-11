import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import { pacingFailureCode } from './entrypoints/background';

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
