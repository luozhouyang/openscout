export * from './page.ts';
export { PLATFORM_MANIFEST } from './manifest.ts';
import { PLATFORM_MANIFEST } from './manifest.ts';
import { createInstagramAdapter } from './page.ts';
export const platformAdapter = Object.assign(createInstagramAdapter(), {
  manifest: PLATFORM_MANIFEST,
});
export default platformAdapter;
