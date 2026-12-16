import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import type { PlatformManifest, PlatformOperation } from '@product-scout/platform-contract';

export function assertManifestConformance(
  manifest: PlatformManifest,
  drivers: { operations: readonly PlatformOperation[]; check: (op: PlatformOperation) => boolean },
): void {
  for (const [operation, routes] of Object.entries(manifest.routes)) {
    if (!routes || routes.length === 0) continue;
    const op = operation as PlatformOperation;
    if (!drivers.operations.includes(op) || !drivers.check(op)) {
      throw new Error(`Platform ${manifest.id} declares route for ${op} but no driver handles it`);
    }
  }
}

export function loadFixtureText(relativePath: string, baseUrl: string = import.meta.url): string {
  return readFileSync(fileURLToPath(new URL(relativePath, baseUrl)), 'utf8');
}
