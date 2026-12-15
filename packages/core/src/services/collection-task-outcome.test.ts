import { describe, expect, it } from 'vitest';

import { deriveCollectionOutcome } from './collection-task-outcome.ts';

const step = (
  status:
    | 'pending'
    | 'running'
    | 'completed'
    | 'failed'
    | 'cancelled'
    | 'blocked'
    | 'retry_scheduled',
) => ({ status });

describe('deriveCollectionOutcome', () => {
  it('completes only when every platform completed', () => {
    expect(deriveCollectionOutcome([step('completed'), step('completed')])).toBe('completed');
  });

  it('returns partial when one platform completed and another failed', () => {
    expect(deriveCollectionOutcome([step('completed'), step('failed')])).toBe('partial');
  });

  it('keeps blocked and retry_scheduled visible even with completed siblings', () => {
    expect(deriveCollectionOutcome([step('completed'), step('blocked')])).toBe('blocked');
    expect(deriveCollectionOutcome([step('completed'), step('retry_scheduled')])).toBe(
      'retry_scheduled',
    );
    expect(deriveCollectionOutcome([step('blocked'), step('retry_scheduled')])).toBe('blocked');
  });

  it('stays running while any platform is pending or running', () => {
    expect(deriveCollectionOutcome([step('completed'), step('pending')])).toBe('running');
    expect(deriveCollectionOutcome([step('completed'), step('running')])).toBe('running');
    expect(deriveCollectionOutcome([step('completed'), step('blocked'), step('running')])).toBe(
      'running',
    );
  });

  it('fails when no platform completed and all settled with failures', () => {
    expect(deriveCollectionOutcome([step('failed'), step('cancelled')])).toBe('failed');
    expect(deriveCollectionOutcome([step('cancelled')])).toBe('cancelled');
  });
});
