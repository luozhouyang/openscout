import { describe, expect, it } from 'vitest';

import {
  NAV_ITEMS,
  SETTINGS_NAV_ITEM,
  findNavItem,
  isNavItemActive,
} from '../../src/components/app-sidebar.tsx';

describe('sidebar navigation', () => {
  it('has nine primary entries including keywords after products', () => {
    expect(NAV_ITEMS.map((item) => item.to)).toEqual([
      '/dashboard',
      '/discovery/opportunities',
      '/products',
      '/keywords',
      '/tracking',
      '/suppliers',
      '/reports',
      '/research',
      '/collection',
    ]);
    expect(NAV_ITEMS[3]?.title).toBe('keywords.nav.title');
    expect(SETTINGS_NAV_ITEM.to).toBe('/settings/platforms');
  });

  it('keeps discovery, products and settings active on child paths', () => {
    expect(isNavItemActive(NAV_ITEMS[1]!, '/discovery/opportunities')).toBe(true);
    expect(isNavItemActive(NAV_ITEMS[2]!, '/products/p1')).toBe(true);
    expect(isNavItemActive(NAV_ITEMS[3]!, '/keywords')).toBe(true);
    expect(findNavItem('/keywords')?.to).toBe('/keywords');
    expect(isNavItemActive(SETTINGS_NAV_ITEM, '/settings/skills')).toBe(true);
  });

  it('maps a product detail route to the product entry', () => {
    expect(findNavItem('/products/p1')?.to).toBe('/products');
  });
});
