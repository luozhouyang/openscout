import { describe, expect, it } from 'vitest';

import { SCHEDULE_PLATFORM_OPTIONS } from './platform-options';

describe('schedule platform options', () => {
  it('offers Amazon alongside Etsy and Temu', () => {
    expect(SCHEDULE_PLATFORM_OPTIONS.map((option) => option.value)).toEqual([
      'etsy',
      'temu',
      'amazon',
    ]);
    expect(SCHEDULE_PLATFORM_OPTIONS.find((option) => option.value === 'amazon')?.label).toBe(
      'Amazon',
    );
  });
});
