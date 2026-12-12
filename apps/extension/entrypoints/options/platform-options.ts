import type { CollectPlatform } from '@product-scout/contracts';

/**
 * Schedule platform picker order.
 *
 * Kept as data so the options page and its test do not duplicate the list, and
 * so adding a collect platform is a single edit next to the contracts tuple.
 */
export const SCHEDULE_PLATFORM_OPTIONS: ReadonlyArray<{
  value: CollectPlatform;
  label: string;
}> = [
  { value: 'etsy', label: 'Etsy' },
  { value: 'temu', label: 'Temu' },
  { value: 'amazon', label: 'Amazon' },
];
