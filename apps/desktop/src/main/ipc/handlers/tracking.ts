import type { IpcInput, IpcOutput } from '@product-scout/contracts';

export const TRACKING_IPC_CHANNELS = [
  'tracking.list',
  'tracking.updateSettings',
  'tracking.refresh',
] as const;

export type TrackingIpcHandlers = {
  [K in (typeof TRACKING_IPC_CHANNELS)[number]]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

export interface TrackingServicePort {
  list(input: IpcInput<'tracking.list'>): IpcOutput<'tracking.list'>;
  updateSettings(input: IpcInput<'tracking.updateSettings'>): IpcOutput<'tracking.updateSettings'>;
  refresh(input: IpcInput<'tracking.refresh'>): Promise<IpcOutput<'tracking.refresh'>>;
}

export function createTrackingIpcHandlers(deps: {
  tracking: TrackingServicePort;
}): TrackingIpcHandlers {
  return {
    'tracking.list': async (input) => deps.tracking.list(input ?? {}),
    'tracking.updateSettings': async (input) => deps.tracking.updateSettings(input),
    'tracking.refresh': async (input) => deps.tracking.refresh(input),
  };
}
