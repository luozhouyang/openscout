import type { OpsConnection } from '../../../../bindings/github.com/luozhouyang/openscout/apps/desktop/services/models';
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
