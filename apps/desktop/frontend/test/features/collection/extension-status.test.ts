import type { ExtensionStatus } from '@openscout/contracts';
import { describe, expect, it } from 'vitest';

import { extensionState } from '../../../src/features/collection/extension-status';

const PAIRED: ExtensionStatus = { installed: true, connected: false, auth: 'paired' };

describe('extensionState', () => {
  it('reports loading until the channel answers', () => {
    expect(extensionState(undefined)).toBe('loading');
  });

  it('reports connected before anything else', () => {
    expect(extensionState({ ...PAIRED, connected: true })).toBe('connected');
  });

  it('reports a pending approval', () => {
    expect(extensionState({ ...PAIRED, auth: 'pending' })).toBe('pending');
  });

  it('distinguishes paired-but-offline from unpaired', () => {
    expect(extensionState({ installed: false, connected: false })).toBe('notPaired');
    expect(extensionState(PAIRED)).toBe('pairedOffline');
  });
});
