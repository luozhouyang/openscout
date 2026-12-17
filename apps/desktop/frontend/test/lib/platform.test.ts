import { afterEach, describe, expect, it } from 'vitest';

import { detectPlatform } from '../../src/lib/platform';

const wailsWindow = window as unknown as { _wails?: { environment?: { OS?: string } } };

afterEach(() => {
  delete wailsWindow._wails;
});

describe('detectPlatform', () => {
  it.each([
    ['darwin', 'macos'],
    ['windows', 'windows'],
    ['linux', 'linux'],
  ] as const)('maps %s to %s', (os, expected) => {
    wailsWindow._wails = { environment: { OS: os } };
    expect(detectPlatform()).toBe(expected);
  });

  it('falls back to web when running without a Wails environment', () => {
    expect(detectPlatform()).toBe('web');
  });
});
