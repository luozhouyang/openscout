import { createDesktopApiClient } from './desktop-api';

/**
 * Shared API client instance used by desktop routes and hooks.
 * All operations resolve to generated Wails bindings and typed runtime events.
 */
export const apiClient = createDesktopApiClient();

export { createDesktopApiClient } from './desktop-api';
export type { DesktopApiOptions } from './desktop-api';
export type { OpenScoutApi } from './open-scout-api';
