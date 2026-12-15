import type { ResearchService } from '@product-scout/core';
import type { IpcInput, IpcOutput } from '@product-scout/contracts';

/**
 * Lifecycle controls split from `research.ts`.
 *
 * The service owns terminal guards and idempotency: pausing a paused task is a
 * no-op, cancelling a terminal task returns it unchanged, and `rerunStep` only
 * accepts failed/completed steps. IPC handlers stay thin.
 */
export const RESEARCH_CONTROL_CHANNELS = [
  'research.pause',
  'research.resume',
  'research.cancel',
  'research.retry',
  'research.rerunStep',
] as const;

export type ResearchControlIpcChannel = (typeof RESEARCH_CONTROL_CHANNELS)[number];

export type ResearchControlIpcHandlers = {
  [K in ResearchControlIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

export function createResearchControlIpcHandlers(
  research: ResearchService,
): ResearchControlIpcHandlers {
  return {
    'research.pause': async (input) => research.pause(input.id),
    'research.resume': async (input) => research.resume(input.id),
    'research.cancel': async (input) => research.cancel(input.id),
    'research.retry': async (input) =>
      input.mode === undefined
        ? research.retry(input.id)
        : research.retry(input.id, { mode: input.mode }),
    'research.rerunStep': async (input) => research.rerunStep(input.taskId, input.stepId),
  };
}
