import type {
  OpsConnection,
  OpsPlatformDescriptor,
} from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
import { OpsStoresService } from '../../../lib/bindings';

export const CONNECTION_PAGE_SIZE = 100;
export const CONNECTION_MAX_PAGES = 100;

/**
 * Load every stored store connection by paging through ListConnections until
 * a short page is returned. A hard page cap bounds a misbehaving backend that
 * ignores offset; null/undefined responses are treated as an empty page.
 */
export async function fetchAllConnections(): Promise<OpsConnection[]> {
  const all: OpsConnection[] = [];
  for (let page = 0; page < CONNECTION_MAX_PAGES; page += 1) {
    const result = await OpsStoresService.ListConnections({
      limit: CONNECTION_PAGE_SIZE,
      offset: page * CONNECTION_PAGE_SIZE,
    });
    const connections = result?.connections ?? [];
    all.push(...connections);
    if (connections.length < CONNECTION_PAGE_SIZE) {
      break;
    }
  }
  return all;
}

/** Load the platform connection descriptors from the backend. */
export async function fetchPlatformCatalog(): Promise<OpsPlatformDescriptor[]> {
  const catalog = await OpsStoresService.GetPlatformCatalog();
  return catalog ?? [];
}

/** Resolve a platform's display name, falling back to its raw identifier. */
export function platformLabel(platform: string, catalog: OpsPlatformDescriptor[]): string {
  const descriptor = catalog.find((item) => item.platform === platform);
  return descriptor?.displayName || platform;
}

/**
 * Build platform filter options without the "all platforms" entry. Catalog
 * order wins, then any stored connection platforms missing from the catalog.
 */
export function platformOptions(
  catalog: OpsPlatformDescriptor[],
  connections: OpsConnection[],
): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = [];
  const seen = new Set<string>();

  for (const descriptor of catalog) {
    if (seen.has(descriptor.platform)) {
      continue;
    }
    seen.add(descriptor.platform);
    options.push({
      value: descriptor.platform,
      label: descriptor.displayName || descriptor.platform,
    });
  }

  for (const connection of connections) {
    const platform = connection.platform;
    if (platform === '' || seen.has(platform)) {
      continue;
    }
    seen.add(platform);
    options.push({ value: platform, label: platform });
  }

  return options;
}
