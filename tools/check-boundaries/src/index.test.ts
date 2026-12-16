import { describe, expect, it } from 'vitest';

import { checkBoundaries } from './index';

describe('checkBoundaries', () => {
  it('rejects platform-amazon -> database', () => {
    const result = checkBoundaries([
      {
        name: '@openscout/platform-amazon',
        dependencies: { '@openscout/database': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('platform-amazon -> database');
  });

  it('accepts core -> intelligence', () => {
    const result = checkBoundaries([
      {
        name: '@openscout/core',
        dependencies: { '@openscout/intelligence': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(true);
  });

  it('accepts desktop -> report-engine for the report export service', () => {
    const result = checkBoundaries([
      {
        name: '@openscout/desktop',
        dependencies: { '@openscout/report-engine': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(true);
  });

  it('rejects a forbidden edge with a non-workspace specifier', () => {
    const result = checkBoundaries([
      {
        name: '@openscout/platform-amazon',
        dependencies: { '@openscout/intelligence': '^1.0.0' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('platform-amazon -> intelligence');
  });

  it('rejects a forbidden edge in devDependencies', () => {
    const result = checkBoundaries([
      {
        name: '@openscout/platform-amazon',
        devDependencies: { '@openscout/database': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('platform-amazon -> database');
  });

  it('fails closed for an unknown package depending on a known package', () => {
    const result = checkBoundaries([
      {
        name: '@openscout/unknown',
        dependencies: { '@openscout/shared': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('unknown -> shared');
  });
});
