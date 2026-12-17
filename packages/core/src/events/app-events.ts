import type {
  ProductReviewAnalysisUpdatedEvent,
  ResearchRun,
  ResearchTask,
  ResearchTaskProgressEvent,
} from '@openscout/contracts';

export type AppEventMap = {
  'research.task.updated': ResearchTask;
  'research.task.progress': ResearchTaskProgressEvent;
  'research.run.updated': ResearchRun;
  'products.reviewAnalysis.updated': ProductReviewAnalysisUpdatedEvent;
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
