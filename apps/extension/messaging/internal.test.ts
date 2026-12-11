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
