import { describe, expect, it } from 'vitest';

import { menuStateFor } from './menu-state.ts';

describe('menuStateFor', () => {
  it('enables the item for a capable desktop', () => {
    expect(menuStateFor({ featuresSeen: true, features: ['collect.quick'] })).toEqual({
      enabled: true,
      title: '添加到 OpenScout',
    });
  });

  it('disables the item for a known older desktop', () => {
    expect(menuStateFor({ featuresSeen: true, features: [] })).toEqual({
      enabled: false,
      title: '添加到 OpenScout（请升级桌面应用）',
    });
  });

  it('keeps the item visible when capability is unknown', () => {
    expect(menuStateFor({ featuresSeen: false })).toEqual({
      enabled: true,
      title: '添加到 OpenScout',
    });
  });
});
