import { describe, expect, it } from 'vitest';

import { checkBoundaries } from './index';

describe('checkBoundaries', () => {
  it('rejects platform-amazon -> database', () => {
    const result = checkBoundaries([
      {
        name: '@product-scout/platform-amazon',
        dependencies: { '@product-scout/database': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('platform-amazon -> database');
  });

  it('accepts core -> intelligence', () => {
    const result = checkBoundaries([
      {
        name: '@product-scout/core',
        dependencies: { '@product-scout/intelligence': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(true);
  });

  it('accepts desktop -> report-engine for the report export service', () => {
    const result = checkBoundaries([
      {
        name: '@product-scout/desktop',
        dependencies: { '@product-scout/report-engine': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(true);
  });

  it('rejects a forbidden edge with a non-workspace specifier', () => {
    const result = checkBoundaries([
      {
        name: '@product-scout/platform-amazon',
        dependencies: { '@product-scout/intelligence': '^1.0.0' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('platform-amazon -> intelligence');
  });

  it('rejects a forbidden edge in devDependencies', () => {
    const result = checkBoundaries([
      {
        name: '@product-scout/platform-amazon',
        devDependencies: { '@product-scout/database': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('platform-amazon -> database');
  });

  it('fails closed for an unknown package depending on a known package', () => {
    const result = checkBoundaries([
      {
        name: '@product-scout/unknown',
        dependencies: { '@product-scout/shared': 'workspace:*' },
      },
    ]);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('unknown -> shared');
  });
});
