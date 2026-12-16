import { describe, expect, it } from 'vitest';

import { decideCloseAction } from './close-to-tray.ts';

describe('decideCloseAction', () => {
  it('hides when close-to-tray is on and no quit is under way', () => {
    expect(decideCloseAction({ closeToTray: true, isQuitting: false })).toBe('hide');
  });

  it('closes while quitting even when close-to-tray is on', () => {
    expect(decideCloseAction({ closeToTray: true, isQuitting: true })).toBe('close');
  });

  it('closes when the preference is off', () => {
    expect(decideCloseAction({ closeToTray: false, isQuitting: false })).toBe('close');
    expect(decideCloseAction({ closeToTray: false, isQuitting: true })).toBe('close');
  });
});
