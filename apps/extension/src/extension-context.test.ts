import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ sendMessage: vi.fn() }));

vi.mock('wxt/browser', () => ({
  browser: { runtime: { sendMessage: mocks.sendMessage } },
}));

import { isExtensionContextInvalidated, sendRuntimeMessageQuietly } from './extension-context';

beforeEach(() => {
  mocks.sendMessage.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('extension context invalidation', () => {
  it('recognizes only Chrome invalidation errors', () => {
    expect(isExtensionContextInvalidated(new Error('Extension context invalidated.'))).toBe(true);
    expect(isExtensionContextInvalidated(new Error('Network down'))).toBe(false);
    expect(isExtensionContextInvalidated('Extension context invalidated.')).toBe(false);
  });

  it('swallows a synchronous send failure after invalidation', () => {
    mocks.sendMessage.mockImplementation(() => {
      throw new Error('Extension context invalidated.');
    });

    expect(() => sendRuntimeMessageQuietly({ type: 'status' })).not.toThrow();
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('swallows an asynchronous send rejection after invalidation', async () => {
    mocks.sendMessage.mockRejectedValue(new Error('Extension context invalidated.'));

    expect(() => sendRuntimeMessageQuietly({ type: 'status' })).not.toThrow();
    await Promise.resolve();
  });

  it('logs but does not throw an unrelated synchronous send failure', () => {
    mocks.sendMessage.mockImplementation(() => {
      throw new Error('unexpected transport failure');
    });

    expect(() => sendRuntimeMessageQuietly({ type: 'status' })).not.toThrow();
    expect(console.warn).toHaveBeenCalledOnce();
  });
});
