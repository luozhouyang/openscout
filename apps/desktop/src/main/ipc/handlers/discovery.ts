import type { IpcInput, IpcOutput } from '@product-scout/contracts';

export const DISCOVERY_IPC_CHANNELS = [
  'discovery.getNiches',
  'discovery.discoverNiches',
  'discovery.getLastRun',
] as const;

export type DiscoveryIpcHandlers = {
  [K in (typeof DISCOVERY_IPC_CHANNELS)[number]]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

export interface DiscoveryServicePort {
  listNiches(): IpcOutput<'discovery.getNiches'>;
  discover(input: IpcInput<'discovery.discoverNiches'>): IpcOutput<'discovery.discoverNiches'>;
  getLastRun(): IpcOutput<'discovery.getLastRun'>;
}

export function createDiscoveryIpcHandlers(deps: {
  discovery: DiscoveryServicePort;
}): DiscoveryIpcHandlers {
  return {
    'discovery.getNiches': async () => deps.discovery.listNiches(),
    'discovery.discoverNiches': async (input) => deps.discovery.discover(input),
    'discovery.getLastRun': async () => deps.discovery.getLastRun(),
  };
}
