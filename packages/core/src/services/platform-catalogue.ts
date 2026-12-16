import type { PlatformRepository } from '@openscout/database';

/**
 * Renders a connector platform key as the default display name, e.g. `etsy`
 * becomes `Etsy` and `google-shopping` becomes `Google Shopping`.
 *
 * The database is the source of truth once a row exists: this only supplies the
 * label for a platform the workspace has not seen before, so a user rename is
 * never overwritten.
 */
export function platformDisplayName(platform: string): string {
  return platform
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Adds every registered marketplace platform to the local catalogue.
 *
 * Called once when the container opens. Missing rows are inserted with the
 * connector's platform key as id and name; existing rows are left untouched so
 * the user's enabled flag and display name survive restarts. Sourcing and trend
 * connectors are not marketplace platforms and never appear here.
 */
export function syncPlatformCatalogue(
  platforms: PlatformRepository,
  marketplacePlatforms: readonly string[],
): void {
  for (const platform of marketplacePlatforms) {
    platforms.ensure({
      id: platform,
      name: platform,
      displayName: platformDisplayName(platform),
    });
  }
}
