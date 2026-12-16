export * from './page.ts';
export { PLATFORM_MANIFEST } from './manifest.ts';
import { PLATFORM_MANIFEST } from './manifest.ts';
import { createTiktokAdapter } from './page.ts';
export const platformAdapter = Object.assign(createTiktokAdapter(), {
  manifest: PLATFORM_MANIFEST,
});
export default platformAdapter;
