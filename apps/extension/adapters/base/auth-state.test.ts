import { describe, expect, it } from 'vitest';

import { EtsyAdapter } from '../etsy/index';
import { detectPage } from '../../extractors/page-detector';
import { detectAuthState } from './auth-state';
import { AdapterRegistry } from './registry';

function html(markup: string): Document {
  return new DOMParser().parseFromString(markup, 'text/html');
}

describe('detectAuthState', () => {
  it('returns authenticated when the account marker is present', () => {
    expect(detectAuthState('etsy', html('<a data-account-menu href="/you">You</a>'))).toBe(
      'authenticated',
    );
    expect(detectAuthState('temu', html('<div data-testid="user-menu">Account</div>'))).toBe(
      'authenticated',
    );
  });

  it('returns anonymous when the sign-in marker is present', () => {
    expect(detectAuthState('etsy', html('<a href="/signin?from=search">Sign in</a>'))).toBe(
      'anonymous',
    );
    expect(detectAuthState('temu', html('<a href="/login">Log in</a>'))).toBe('anonymous');
  });

  it('returns unknown when neither marker is present', () => {
    expect(detectAuthState('etsy', html('<main>Search</main>'))).toBe('unknown');
    expect(detectAuthState('temu', html('<main>Search</main>'))).toBe('unknown');
  });

  it('does not treat a sign-in link on a logged-in page as anonymous', () => {
    expect(
      detectAuthState(
        'etsy',
        html('<a data-account-menu href="/you">You</a><a href="/signin">Sign in</a>'),
      ),
    ).toBe('authenticated');
    expect(
      detectAuthState(
        'temu',
        html('<div data-user-id="42">Account</div><a href="/login">Log in</a>'),
      ),
    ).toBe('authenticated');
  });

  it('returns unknown for an unregistered platform', () => {
    expect(detectAuthState('amazon', html('<a data-account-menu href="/you">You</a>'))).toBe(
      'unknown',
    );
  });

  it('returns unknown when a selector throws instead of failing detection', () => {
    const throwing = {
      querySelector: () => {
        throw new Error('invalid selector');
      },
    } as unknown as Document;

    expect(detectAuthState('etsy', throwing)).toBe('unknown');
  });
});

describe('detectPage auth state', () => {
  it('fills the page context with the detected login state', () => {
    const registry = new AdapterRegistry();
    registry.register(new EtsyAdapter());
    const document = html('<main><a href="/signin">Sign in</a></main>');

    const detection = detectPage(registry, 'https://www.etsy.com/search?q=mug', document);

    expect(detection?.page.pageType).toBe('search');
    expect(detection?.page.authState).toBe('anonymous');
  });
});
