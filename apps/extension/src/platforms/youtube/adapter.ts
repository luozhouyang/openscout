export * from './page.ts';
export { PLATFORM_MANIFEST } from './manifest.ts';
import { PLATFORM_MANIFEST } from './manifest.ts';
import { createYoutubeAdapter } from './page.ts';
export const platformAdapter = Object.assign(createYoutubeAdapter(), {
  manifest: PLATFORM_MANIFEST,
});
export default platformAdapter;
