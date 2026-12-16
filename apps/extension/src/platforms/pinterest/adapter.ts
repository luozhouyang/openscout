export * from './page.ts';
export { PLATFORM_MANIFEST } from './manifest.ts';
import { PLATFORM_MANIFEST } from './manifest.ts';
import { createPinterestAdapter } from './page.ts';
export const platformAdapter = Object.assign(createPinterestAdapter(), {
  manifest: PLATFORM_MANIFEST,
});
export default platformAdapter;
