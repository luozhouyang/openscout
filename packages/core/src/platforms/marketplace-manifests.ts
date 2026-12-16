import type { PlatformManifest } from '@product-scout/contracts';

function manifest(
  id: 'amazon' | 'etsy' | 'temu',
  name: string,
  hosts: string[],
  matches: string[],
): PlatformManifest {
  return {
    id,
    name,
    kind: 'marketplace',
    hosts,
    matches,
    capabilities: {
      'marketplace.search': true,
      'marketplace.productDetail': true,
      'marketplace.sellerDetail': true,
      'marketplace.reviews': true,
    },
    routes: {},
    extractorVersion: '1.0.0',
  };
}

export const MARKETPLACE_MANIFESTS: readonly PlatformManifest[] = [
  manifest('amazon', 'Amazon', ['amazon.com'], ['https://www.amazon.com/*']),
  manifest('etsy', 'Etsy', ['etsy.com'], ['https://www.etsy.com/*']),
  manifest('temu', 'Temu', ['temu.com'], ['https://www.temu.com/*']),
];
