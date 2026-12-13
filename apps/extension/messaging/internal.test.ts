import { COLLECT_PLATFORMS } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import { INTERNAL_MESSAGE_TYPE, isInternalRequest } from './internal.ts';

describe('channel reconnect request', () => {
  it('accepts the renamed channel.reconnect action', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'channel.reconnect' })).toBe(
      true,
    );
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'legacy.reconnect' })).toBe(
      false,
    );
  });

  it('accepts the desktop.open action', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'desktop.open' })).toBe(true);
  });

  it('accepts the desktop.launch action', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'desktop.launch' })).toBe(true);
  });

  it('accepts the explicit channel.repair action', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'channel.repair' })).toBe(true);
  });
});

describe('schedule requests', () => {
  it('accepts schedule.save only with a schedule payload', () => {
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'schedule.save',
        schedule: { name: 'Morning search' },
      }),
    ).toBe(true);
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'schedule.save' })).toBe(false);
  });

  it('requires a schedule id for remove and run', () => {
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'schedule.remove',
        scheduleId: 'schedule:00000000-0000-4000-8000-000000000000',
      }),
    ).toBe(true);
    expect(
      isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'schedule.run', scheduleId: '' }),
    ).toBe(false);
  });

  it('accepts schedule.acknowledge without extra fields', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'schedule.acknowledge' })).toBe(
      true,
    );
  });
});

describe('pacing requests', () => {
  it('requires a platform for pacing.clear', () => {
    expect(
      isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'pacing.clear', platform: 'etsy' }),
    ).toBe(true);
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'pacing.clear' })).toBe(false);
  });
});

describe('social session requests', () => {
  it('accepts social.session.pending without extra fields', () => {
    expect(
      isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'social.session.pending' }),
    ).toBe(true);
  });

  it('requires a bounded request id for social.session.start', () => {
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.session.start',
        requestId: 'request-1',
      }),
    ).toBe(true);
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'social.session.start' })).toBe(
      false,
    );
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.session.start',
        requestId: '',
      }),
    ).toBe(false);
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.session.start',
        requestId: 'r'.repeat(200),
      }),
    ).toBe(true);
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.session.start',
        requestId: 'r'.repeat(201),
      }),
    ).toBe(false);
  });
});

describe('session requests', () => {
  const sessionId = 'session:00000000-0000-4000-8000-000000000000';

  it('accepts session.start only with an id, platform, url and optional auth state', () => {
    const base = {
      type: INTERNAL_MESSAGE_TYPE,
      action: 'session.start',
      sessionId,
      platform: 'etsy',
      url: 'https://www.etsy.com/search?q=mug',
    };
    expect(isInternalRequest(base)).toBe(true);
    expect(isInternalRequest({ ...base, authState: 'anonymous', query: 'mug' })).toBe(true);

    expect(isInternalRequest({ ...base, sessionId: 'session:bad' })).toBe(false);
    expect(isInternalRequest({ ...base, sessionId: undefined })).toBe(false);
    // The platform tuple is owned by contracts; this validator only checks
    // membership, so an unknown platform is the stable negative case.
    expect(isInternalRequest({ ...base, platform: 'walmart' })).toBe(false);
    expect(isInternalRequest({ ...base, url: '' })).toBe(false);
    expect(isInternalRequest({ ...base, url: 'https://www.etsy.com/' + 'x'.repeat(2048) })).toBe(
      false,
    );
    expect(isInternalRequest({ ...base, query: 'q'.repeat(501) })).toBe(false);
    expect(isInternalRequest({ ...base, authState: 'signed-in' })).toBe(false);
    for (const platform of COLLECT_PLATFORMS) {
      expect(isInternalRequest({ ...base, platform })).toBe(true);
    }
  });

  it('accepts session.append only with a bounded batch shape', () => {
    const base = {
      type: INTERNAL_MESSAGE_TYPE,
      action: 'session.append',
      sessionId,
      platform: 'temu',
      pageUrl: 'https://www.temu.com/search_result.html?search_key=mug',
      batchIndex: 0,
      records: [{ platform: 'temu', externalId: '1' }],
      extractedAt: '2026-12-11T00:00:00.000Z',
      warnings: [],
      completeness: 1,
    };
    expect(isInternalRequest(base)).toBe(true);
    expect(isInternalRequest({ ...base, authState: 'unknown' })).toBe(true);

    expect(isInternalRequest({ ...base, batchIndex: -1 })).toBe(false);
    expect(isInternalRequest({ ...base, batchIndex: 0.5 })).toBe(false);
    expect(isInternalRequest({ ...base, records: 'nope' })).toBe(false);
    expect(isInternalRequest({ ...base, records: Array.from({ length: 101 }, () => ({})) })).toBe(
      false,
    );
    expect(isInternalRequest({ ...base, extractedAt: '' })).toBe(false);
    expect(isInternalRequest({ ...base, extractedAt: 'yesterday' })).toBe(false);
    expect(isInternalRequest({ ...base, authState: 'yes' })).toBe(false);
    expect(isInternalRequest({ ...base, warnings: ['ok', 1] })).toBe(false);
    expect(
      isInternalRequest({ ...base, warnings: Array.from({ length: 51 }, () => 'warning') }),
    ).toBe(false);
    expect(isInternalRequest({ ...base, warnings: ['w'.repeat(501)] })).toBe(false);
    expect(isInternalRequest({ ...base, completeness: 1.5 })).toBe(false);
  });

  it('accepts session.stop with an optional stable error code', () => {
    expect(
      isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'session.stop', sessionId }),
    ).toBe(true);
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'session.stop',
        sessionId,
        errorCode: 'AUTH_STATE_CHANGED',
      }),
    ).toBe(true);
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'session.stop' })).toBe(false);
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'session.stop',
        sessionId,
        errorCode: 'E'.repeat(65),
      }),
    ).toBe(false);
  });

  it('accepts a retry-sync request only for a session id', () => {
    expect(
      isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'session.retry-sync', sessionId }),
    ).toBe(true);
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'session.retry-sync' })).toBe(
      false,
    );
  });
});

describe('social debug requests', () => {
  it('accepts the stored debug flag request without a payload', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'social.debug.status' })).toBe(
      true,
    );
  });

  it('requires a boolean for social.debug.setEnabled', () => {
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.debug.setEnabled',
        enabled: true,
      }),
    ).toBe(true);
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.debug.setEnabled',
        enabled: false,
      }),
    ).toBe(true);
    expect(
      isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'social.debug.setEnabled' }),
    ).toBe(false);
    expect(
      isInternalRequest({
        type: INTERNAL_MESSAGE_TYPE,
        action: 'social.debug.setEnabled',
        enabled: 'true',
      }),
    ).toBe(false);
  });

  it('does not accept the direct-to-tab export action as a background request', () => {
    expect(isInternalRequest({ type: INTERNAL_MESSAGE_TYPE, action: 'social.debug.export' })).toBe(
      false,
    );
  });
});
