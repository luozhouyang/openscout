import { createPlatformRegistry } from '@product-scout/contracts';
import { AMAZON_MANIFEST } from './amazon/manifest.ts';
import { ETSY_MANIFEST } from './etsy/manifest.ts';
import { TEMU_MANIFEST } from './temu/manifest.ts';

export const PLATFORM_MANIFESTS = [AMAZON_MANIFEST, ETSY_MANIFEST, TEMU_MANIFEST] as const;
export const platformRegistry = createPlatformRegistry(PLATFORM_MANIFESTS);
