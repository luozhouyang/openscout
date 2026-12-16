import { describe, expect, it } from 'vitest';

import { TabManager, type TabOwnershipStore } from './tab-manager.ts';

function memoryOwnership(initial: number[] = []): TabOwnershipStore & { ids: number[] } {
  const ids = [...initial];
  return {
    ids,
    async load() {
      return [...ids];
    },
    async save(tabIds: number[]) {
      ids.splice(0, ids.length, ...tabIds);
    },
  };
}

describe('TabManager', () => {
  it('persists ownership when a task tab is opened', async () => {
    const ownership = memoryOwnership();
    const manager = new TabManager({
      createTab: async () => 11,
      ownership,
    });

    await manager.openTaskTab('https://www.etsy.com/search?q=test');
    expect(manager.ownsTab(11)).toBe(true);
    expect(ownership.ids).toEqual([11]);
  });

  it('restores persisted tabs and prunes ones that no longer exist', async () => {
    const ownership = memoryOwnership([11, 12]);
    const manager = new TabManager({
      ownership,
      getTab: async (tabId) => {
        if (tabId === 11) {
          return { id: 11 };
        }
        throw new Error('no tab');
      },
    });

    await expect(manager.restore()).resolves.toEqual([11]);
    expect(manager.ownsTab(11)).toBe(true);
    expect(manager.ownsTab(12)).toBe(false);
    expect(ownership.ids).toEqual([11]);
  });

  it('opens background task tabs without activating them', async () => {
    const ownership = memoryOwnership();
    const activations: boolean[] = [];
    const manager = new TabManager({
      createTab: async (_url, active) => {
        activations.push(active);
        return 12;
      },
      ownership,
    });

    await manager.openTaskTab('https://www.etsy.com/search?q=test', { active: false });
    await manager.openTaskTab('https://www.etsy.com/search?q=test');

    expect(activations).toEqual([false, true]);
    expect(manager.ownsTab(12)).toBe(true);
  });

  it('refuses to focus tabs it did not create', async () => {
    const manager = new TabManager({ ownership: memoryOwnership() });
    await expect(manager.focusTaskTab(99)).rejects.toThrow(/not created/);
  });
});
