import { createPlatformRegistry } from '@product-scout/platform-contract';
import { AMAZON_MANIFEST } from '@product-scout/platform-amazon/manifest';
import { ETSY_MANIFEST } from '@product-scout/platform-etsy/manifest';
import { TEMU_MANIFEST } from '@product-scout/platform-temu/manifest';

export const PLATFORM_MANIFESTS = [AMAZON_MANIFEST, ETSY_MANIFEST, TEMU_MANIFEST] as const;
export const platformRegistry = createPlatformRegistry(PLATFORM_MANIFESTS);
