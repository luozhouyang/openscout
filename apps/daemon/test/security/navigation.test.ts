import { describe, expect, it } from 'vitest';

import { isAllowedNavigation } from '../../src/security/navigation';

describe('isAllowedNavigation', () => {
  it('allows the dev server origin', () => {
    expect(isAllowedNavigation('http://localhost:5173/dashboard', 'http://localhost:5173')).toBe(
      true,
    );
  });

  it('allows file URLs in production', () => {
    expect(isAllowedNavigation('file:///app/out/renderer/index.html', undefined)).toBe(true);
  });

  it('rejects remote origins', () => {
    expect(isAllowedNavigation('https://evil.example/dashboard', 'http://localhost:5173')).toBe(
      false,
    );
  });

  it('allows files inside the bundled renderer root', () => {
    expect(
      isAllowedNavigation('file:///app/out/renderer/index.html', undefined, '/app/out/renderer'),
    ).toBe(true);
  });

  it('rejects local files outside the renderer root', () => {
    expect(isAllowedNavigation('file:///etc/passwd', undefined, '/app/out/renderer')).toBe(false);
    expect(
      isAllowedNavigation(
        'file:///app/out/renderer/../../secrets.html',
        undefined,
        '/app/out/renderer',
      ),
    ).toBe(false);
  });

  it('rejects file URLs hosted outside the local bundle root', () => {
    expect(
      isAllowedNavigation(
        'file://evil.example/app/out/renderer/index.html',
        undefined,
        '/app/out/renderer',
      ),
    ).toBe(false);
  });
});
