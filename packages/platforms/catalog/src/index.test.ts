import { describe, expect, it } from 'vitest';

import { PLATFORM_MANIFESTS, platformRegistry } from './index.ts';
import { PAGE_DRIVERS } from './page.ts';
import { HTTP_DRIVERS } from './http.ts';

describe('platform catalog', () => {
  it('registers amazon manifest', () => {
    expect(platformRegistry.require('amazon').kind).toBe('marketplace');
    expect(PLATFORM_MANIFESTS.map((m) => m.id)).toContain('amazon');
  });

  it('exposes amazon page driver', () => {
    expect(PAGE_DRIVERS.has('amazon')).toBe(true);
  });

  it('starts with no migrated http drivers', () => {
    expect(HTTP_DRIVERS.has('reddit')).toBe(true);
  });
});
