import { createBrowserApi } from './browser-api';

/** Shared browser api-client instance used by web routes and hooks. */
export const apiClient = createBrowserApi();
