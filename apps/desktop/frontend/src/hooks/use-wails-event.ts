import { Events } from '@wailsio/runtime';
import { useEffect, useRef } from 'react';

import { normalizeBindingOutput } from '../lib/errors';

/** Subscribes to a typed Wails runtime event without component lifecycle management. */
export function subscribeWailsEvent<K extends keyof Events.CustomEvents>(
  eventName: K,
  listener: (payload: Events.CustomEvents[K]) => void,
): () => void {
  return Events.On(eventName, (event) => {
    listener(normalizeBindingOutput<Events.CustomEvents[K]>(event.data));
  });
}

/**
 * Subscribes to a typed Wails runtime event for the lifetime of the component.
 * Event names and payload types come from @wailsio/runtime's generated
 * CustomEvents module augmentation.
 */
export function useWailsEvent<K extends keyof Events.CustomEvents>(
  eventName: K,
  handler: (payload: Events.CustomEvents[K]) => void,
): void {
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(
    () => subscribeWailsEvent(eventName, (payload) => handlerRef.current(payload)),
    [eventName],
  );
}
