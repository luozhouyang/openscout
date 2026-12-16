import { useQuery, type UseQueryOptions, type UseQueryResult } from '@tanstack/react-query';
import type { IpcChannel, IpcInput, IpcOutput } from '@openscout/contracts';

import { invokeIpc } from '../lib/ipc';

export type UseIpcQueryOptions<TOutput> = Omit<
  UseQueryOptions<TOutput, Error, TOutput, readonly unknown[]>,
  'queryKey' | 'queryFn'
>;

function isChannelFirst<K extends IpcChannel>(
  channelOrInput: K | IpcInput<K> | undefined,
): channelOrInput is IpcInput<K> | undefined {
  // IPC inputs are always objects (or undefined); a second string argument is
  // therefore the channel in the `(key, channel, input)` overload.
  return typeof channelOrInput !== 'string';
}

/**
 * Typed TanStack Query wrapper for the IPC contract.
 *
 * Both call styles are supported:
 *
 *   useIpcQuery('dashboard.getSummary')
 *   useIpcQuery('dashboard', 'dashboard.getSummary')
 *
 * Overload dispatch assumption: every `IpcMap` input is an object or
 * `undefined`, so a string second argument is unambiguously the channel in the
 * keyed form. If a future channel accepts a string input, use the explicit
 * keyed signature `useIpcQuery(key, channel, input)`; the keyed form is checked
 * first and remains unambiguous.
 *
 * The generated query key always contains the channel and input, so different
 * filters never share a cache entry.
 */
export function useIpcQuery<K extends IpcChannel>(
  channel: K,
  input?: IpcInput<K>,
  options?: UseIpcQueryOptions<IpcOutput<K>>,
): UseQueryResult<IpcOutput<K>, Error>;
export function useIpcQuery<K extends IpcChannel>(
  key: string,
  channel: K,
  input?: IpcInput<K>,
  options?: UseIpcQueryOptions<IpcOutput<K>>,
): UseQueryResult<IpcOutput<K>, Error>;
export function useIpcQuery<K extends IpcChannel>(
  keyOrChannel: string,
  channelOrInput?: IpcInput<K> | K,
  inputOrOptions?: IpcInput<K> | UseIpcQueryOptions<IpcOutput<K>>,
  maybeOptions?: UseIpcQueryOptions<IpcOutput<K>>,
): UseQueryResult<IpcOutput<K>, Error> {
  const channelFirst = isChannelFirst(channelOrInput);
  const key = channelFirst ? undefined : (keyOrChannel as string);
  const channel = (channelFirst ? keyOrChannel : channelOrInput) as K;
  const input = (channelFirst ? channelOrInput : inputOrOptions) as IpcInput<K> | undefined;
  const options = (channelFirst ? inputOrOptions : maybeOptions) as
    | UseIpcQueryOptions<IpcOutput<K>>
    | undefined;

  const queryKey =
    key === undefined ? (['ipc', channel, input] as const) : ([key, channel, input] as const);

  return useQuery<IpcOutput<K>, Error, IpcOutput<K>, readonly unknown[]>({
    ...options,
    queryKey,
    queryFn: () => invokeIpc(channel, input as IpcInput<K>),
  });
}
