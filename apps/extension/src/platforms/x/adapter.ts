export * from './page.ts';
export { PLATFORM_MANIFEST } from './manifest.ts';
import { PLATFORM_MANIFEST } from './manifest.ts';
import { createXAdapter } from './page.ts';
export const platformAdapter = Object.assign(createXAdapter(), { manifest: PLATFORM_MANIFEST });
export default platformAdapter;
