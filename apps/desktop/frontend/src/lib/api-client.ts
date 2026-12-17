import { createDesktopApiClient } from './desktop-api';

/**
 * Shared api-client instance used by desktop routes and hooks.
 *
 * Migrated resources (app, autostart, update, extension, database, platforms,
 * products bindings, profit, reports) route to generated Wails bindings;
 * un-migrated operations fall back to the legacy HTTP client in browser-api.
 */
export const apiClient = createDesktopApiClient();

export { createBrowserApi } from './browser-api';
export { createDesktopApiClient } from './desktop-api';
export type { DesktopApiOptions } from './desktop-api';
export type { OpenScoutApi } from './browser-api';
