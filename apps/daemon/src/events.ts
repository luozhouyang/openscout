import type { EventSender } from './event-sender.ts';

export type EventListener = (event: string, payload: unknown) => void;

/** Fan-out hub shared by container events, pairing events and UI WebSockets. */
export class EventHub {
  readonly #listeners = new Set<EventListener>();

  subscribe(listener: EventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  publish(event: string, payload: unknown): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event, payload);
      } catch {
        // A broken client must never break event delivery to other clients.
      }
    }
  }

  /** Sender passed to IPC handlers; broadcasts stream events to every UI client. */
  createSender(id = 1): EventSender {
    return {
      id,
      send: (channel, payload) => {
        this.publish(channel, payload);
      },
      isDestroyed: () => false,
    };
  }
}
