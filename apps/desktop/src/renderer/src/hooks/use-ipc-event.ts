import { useEffect, useRef } from 'react';
import type { IpcEventChannel, IpcEventPayload } from '@openscout/contracts';

import { subscribeIpcEvent } from '../lib/ipc';

/**
 * Subscribes to a main-process event for the lifetime of the component. The
 * latest handler is kept in a ref so an inline callback does not force a
 * re-subscribe on every render; the subscription is removed on unmount or when
 * the event channel changes.
 */
export function useIpcEvent<K extends IpcEventChannel>(
  event: K,
  handler: (payload: IpcEventPayload<K>) => void,
): void {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => subscribeIpcEvent(event, (payload) => handlerRef.current(payload)), [event]);
}
