import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  removeAll: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  state: { lastError: undefined as { message?: string } | undefined },
}));

vi.mock('wxt/browser', () => ({
  browser: {
    contextMenus: {
      removeAll: mocks.removeAll,
      create: mocks.create,
      update: mocks.update,
    },
    runtime: {
      get lastError() {
        return mocks.state.lastError;
      },
    },
  },
}));

const { createQuickAddMenu, ensureQuickAddMenu, updateQuickAddMenu } = await import('./menu.ts');

const EXPECTED = {
  id: 'quick-add',
  title: '添加到 ProductScout',
  contexts: ['link', 'image', 'page', 'selection'],
  documentUrlPatterns: [
    'https://www.etsy.com/*',
    'https://www.temu.com/*',
    'https://www.amazon.com/*',
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.state.lastError = undefined;
  mocks.removeAll.mockImplementation((callback?: () => void) => {
    callback?.();
  });
  mocks.create.mockImplementation((_options: unknown, callback?: () => void) => {
    callback?.();
  });
  mocks.update.mockImplementation((_id: string, _props: unknown, callback?: () => void) => {
    callback?.();
  });
});

describe('createQuickAddMenu', () => {
  it('clears stale items before creating the quick add entry', () => {
    let createdAfterRemoveAll = false;
    mocks.removeAll.mockImplementation((callback?: () => void) => {
      mocks.create.mockImplementation(() => {
        createdAfterRemoveAll = true;
      });
      callback?.();
    });

    createQuickAddMenu();

    expect(mocks.removeAll).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(EXPECTED, expect.any(Function));
    expect(createdAfterRemoveAll).toBe(true);
  });

  it('swallows the duplicate id error Chrome reports on a dev reload', () => {
    mocks.state.lastError = { message: 'Cannot create item with duplicate id' };

    expect(() => createQuickAddMenu()).not.toThrow();
  });
});

describe('ensureQuickAddMenu', () => {
  it('creates the item without clearing existing menus', () => {
    ensureQuickAddMenu();

    expect(mocks.removeAll).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(EXPECTED, expect.any(Function));
  });

  it('is a no-op when the item already exists', () => {
    mocks.state.lastError = { message: 'Cannot create item with duplicate id' };

    expect(() => ensureQuickAddMenu()).not.toThrow();
  });
});

describe('updateQuickAddMenu', () => {
  it('disables the item for a known older desktop', () => {
    updateQuickAddMenu({ featuresSeen: true, features: [] });

    expect(mocks.update).toHaveBeenCalledWith(
      'quick-add',
      { enabled: false, title: '添加到 ProductScout（请升级桌面应用）' },
      expect.any(Function),
    );
  });

  it('keeps the item enabled when capability is unknown', () => {
    updateQuickAddMenu({ featuresSeen: false });

    expect(mocks.update).toHaveBeenCalledWith(
      'quick-add',
      { enabled: true, title: '添加到 ProductScout' },
      expect.any(Function),
    );
  });
});
