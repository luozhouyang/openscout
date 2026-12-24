import { describe, expect, it } from 'vitest';

import {
  INTEGRATIONS_NAV_ITEM,
  NAV_GROUPS,
  NAV_ITEMS,
  OPS_NAV_ITEMS,
  SELECTION_NAV_ITEMS,
  SETTINGS_NAV_ITEM,
  findNavItem,
  isNavItemActive,
} from '../../src/components/app-sidebar.tsx';

describe('sidebar navigation', () => {
  it('renders ops group before selection group', () => {
    expect(NAV_GROUPS.map((group) => group.id)).toEqual(['ops', 'selection']);
    expect(NAV_GROUPS[0]?.items).toBe(OPS_NAV_ITEMS);
    expect(NAV_GROUPS[1]?.items).toBe(SELECTION_NAV_ITEMS);
    expect(NAV_GROUPS[0]?.title).toBe('ops.nav.group');
    expect(NAV_GROUPS[1]?.title).toBe('ops.nav.selectionGroup');
  });

  it('has seven ops workspace entries', () => {
    expect(OPS_NAV_ITEMS.map((item) => item.to)).toEqual([
      '/ops',
      '/ops/stores',
      '/ops/products',
      '/ops/orders',
      '/ops/suppliers',
      '/ops/logistics',
      '/ops/ads',
    ]);
    expect(OPS_NAV_ITEMS.every((item) => item.title.startsWith('ops.nav.'))).toBe(true);
  });

  it('keeps nine selection entries with compare beside products', () => {
    expect(NAV_ITEMS).toBe(SELECTION_NAV_ITEMS);
    expect(SELECTION_NAV_ITEMS.map((item) => item.to)).toEqual([
      '/dashboard',
      '/discovery/opportunities',
      '/products',
      '/compare',
      '/keywords',
      '/tracking',
      '/watch',
      '/suppliers',
      '/collection',
    ]);
    expect(SELECTION_NAV_ITEMS[3]?.title).toBe('comparison.nav.title');
    expect(SELECTION_NAV_ITEMS[4]?.title).toBe('keywords.nav.title');
    expect(SETTINGS_NAV_ITEM.to).toBe('/settings/platforms');
  });

  it('keeps discovery, products, compare and settings active on child paths', () => {
    expect(isNavItemActive(SELECTION_NAV_ITEMS[1]!, '/discovery/opportunities')).toBe(true);
    expect(isNavItemActive(SELECTION_NAV_ITEMS[2]!, '/products/p1')).toBe(true);
    expect(isNavItemActive(SELECTION_NAV_ITEMS[3]!, '/compare')).toBe(true);
    expect(isNavItemActive(SELECTION_NAV_ITEMS[4]!, '/keywords')).toBe(true);
    expect(findNavItem('/compare')?.to).toBe('/compare');
    expect(findNavItem('/keywords')?.to).toBe('/keywords');
    expect(isNavItemActive(SETTINGS_NAV_ITEM, '/settings/database')).toBe(true);
  });

  it('maps ops detail routes to the matching ops entry', () => {
    expect(isNavItemActive(OPS_NAV_ITEMS[0]!, '/ops')).toBe(true);
    expect(isNavItemActive(OPS_NAV_ITEMS[0]!, '/ops/orders')).toBe(false);
    expect(isNavItemActive(OPS_NAV_ITEMS[3]!, '/ops/orders/123')).toBe(true);
    expect(findNavItem('/ops/orders/123')?.to).toBe('/ops/orders');
    expect(findNavItem('/ops/stores')?.to).toBe('/ops/stores');
  });

  it('maps a product detail route to the product entry', () => {
    expect(findNavItem('/products/p1')?.to).toBe('/products');
  });

  it('places integrations above settings in navigation', () => {
    expect(INTEGRATIONS_NAV_ITEM.to).toBe('/integrations');
    expect(INTEGRATIONS_NAV_ITEM.title).toBe('integrations.nav.title');
    expect(findNavItem('/integrations')?.to).toBe('/integrations');
    expect(isNavItemActive(INTEGRATIONS_NAV_ITEM, '/integrations')).toBe(true);
  });
});
