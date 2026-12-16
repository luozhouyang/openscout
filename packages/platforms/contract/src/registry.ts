import type { PlatformManifest } from './manifest.ts';
import { PlatformIdSchema, type PlatformId, type PlatformKind } from './platform-id.ts';

export interface PlatformRegistry {
  get(id: PlatformId): PlatformManifest | undefined;
  require(id: PlatformId): PlatformManifest;
  all(): readonly PlatformManifest[];
  listByKind(kind: PlatformKind): readonly PlatformManifest[];
  has(id: PlatformId): boolean;
}

export function createPlatformRegistry(manifests: readonly PlatformManifest[]): PlatformRegistry {
  const byId = new Map<string, PlatformManifest>();
  for (const manifest of manifests) {
    if (!PlatformIdSchema.safeParse(manifest.id).success) {
      throw new Error(`Invalid platform id: ${manifest.id}`);
    }
    if (byId.has(manifest.id)) {
      throw new Error(`Duplicate platform id: ${manifest.id}`);
    }
    byId.set(manifest.id, manifest);
  }

  return {
    get: (id) => byId.get(id),
    require: (id) => {
      const found = byId.get(id);
      if (!found) throw new Error(`Unknown platform: ${id}`);
      return found;
    },
    all: () => [...byId.values()],
    listByKind: (kind) => [...byId.values()].filter((manifest) => manifest.kind === kind),
    has: (id) => byId.has(id),
  };
}
