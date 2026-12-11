import { describe, expect, it } from 'vitest';

import { AuthStateSchema } from './auth.ts';

describe('AuthStateSchema', () => {
  it('accepts the three explicit states', () => {
    expect(AuthStateSchema.parse('authenticated')).toBe('authenticated');
    expect(AuthStateSchema.parse('anonymous')).toBe('anonymous');
    expect(AuthStateSchema.parse('unknown')).toBe('unknown');
  });

  it('rejects guesses and free text', () => {
    expect(AuthStateSchema.safeParse('logged-in').success).toBe(false);
    expect(AuthStateSchema.safeParse('').success).toBe(false);
    expect(AuthStateSchema.safeParse(undefined).success).toBe(false);
  });
});
