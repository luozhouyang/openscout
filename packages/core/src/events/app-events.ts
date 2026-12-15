import type { IpcEventPayload } from '@product-scout/contracts';

/**
 * Renderer-visible application events.
 *
 * The payloads are the same Zod-inferred shapes as the IPC contract, so the
 * desktop event bus and `webContents.send` cannot drift from what the renderer
 * validates. Only channels implemented in M1 are listed here; agent events
 * arrive with the Agent Runtime task.
 */
export type AppEventMap = {
  'research.task.updated': IpcEventPayload<'research.task.updated'>;
  'research.task.progress': IpcEventPayload<'research.task.progress'>;
  'research.run.updated': IpcEventPayload<'research.run.updated'>;
  'products.reviewAnalysis.updated': IpcEventPayload<'products.reviewAnalysis.updated'>;
};

export type AppEventChannel = keyof AppEventMap;

export type AppEventPayload<K extends AppEventChannel> = AppEventMap[K];

/** Runtime list used to whitelist forwarding to renderer windows. */
export const APP_EVENT_CHANNELS = [
  'research.task.updated',
  'research.task.progress',
  'research.run.updated',
  'products.reviewAnalysis.updated',
] as const satisfies readonly AppEventChannel[];

export function isAppEventChannel(value: string): value is AppEventChannel {
  return (APP_EVENT_CHANNELS as readonly string[]).includes(value);
}
