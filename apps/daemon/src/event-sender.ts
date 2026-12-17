export interface EventSender {
  id: number;
  send(channel: string, payload: unknown): void;
  isDestroyed(): boolean;
}
