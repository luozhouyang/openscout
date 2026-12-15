import { MessageEnvelopeSchema, type MessageEnvelope } from '@product-scout/contracts';

export type RouteTarget = 'dispatcher' | 'popup' | 'overlay';

export type RouteErrorCode =
  | 'invalid-envelope'
  | 'invalid-source'
  | 'invalid-target'
  | 'unknown-type';

export type RouteResult =
  | { ok: true; target: RouteTarget; envelope: MessageEnvelope }
  | { ok: false; code: RouteErrorCode };

export type RoutedListener = (envelope: MessageEnvelope) => void;

/**
 * Message types the extension accepts from the desktop app, and where they go.
 *
 * Anything outside this table is dropped; the router never forwards an unknown
 * type towards a UI surface.
 */
export const MESSAGE_ROUTES: Readonly<Record<string, RouteTarget>> = {
  'collect.task': 'dispatcher',
  'collect.pause': 'dispatcher',
  'collect.resume': 'dispatcher',
  'collect.cancel': 'dispatcher',
  'collect.quick.ack': 'dispatcher',
  'collect.session.ack': 'dispatcher',
  'collect.result': 'dispatcher',
  'collect.result.ack': 'dispatcher',
  'social.capture.task': 'dispatcher',
  'social.capture.cancel': 'dispatcher',
  'social.capture.ack': 'dispatcher',
  'social.capture.session.request': 'dispatcher',
  'task.accepted': 'popup',
  'task.progress': 'popup',
  'task.result': 'popup',
  'task.completed': 'popup',
  'task.failed': 'popup',
  'overlay.status': 'overlay',
  'overlay.message': 'overlay',
};

/**
 * Validates and routes desktop channel messages by type (and preserves `correlationId`
 * for the receiving surface).
 *
 * Drop rules (architecture §6.1): an invalid envelope, a non-desktop source, a
 * non-extension target, or an unknown type is discarded and the error code is
 * logged. The raw payload is never trusted before validation.
 */
export class EventRouter {
  private readonly listeners = new Map<RouteTarget, Set<RoutedListener>>();

  route(message: unknown): RouteResult {
    const parsed = MessageEnvelopeSchema.safeParse(message);
    if (!parsed.success) {
      return this.fail('invalid-envelope');
    }

    const envelope = parsed.data as MessageEnvelope;
    if (envelope.source !== 'desktop') {
      return this.fail('invalid-source');
    }
    if (envelope.target !== 'extension') {
      return this.fail('invalid-target');
    }

    const target = MESSAGE_ROUTES[envelope.type];
    if (target === undefined) {
      return this.fail('unknown-type');
    }

    return { ok: true, target, envelope };
  }

  /** Routes and fans out to subscribers. Returns the routing outcome. */
  dispatch(message: unknown): RouteResult {
    const result = this.route(message);
    if (!result.ok) {
      return result;
    }

    const listeners = this.listeners.get(result.target);
    if (listeners === undefined) {
      return result;
    }

    for (const listener of listeners) {
      try {
        listener(result.envelope);
      } catch (error) {
        console.error(`[event-router] ${result.target} listener failed`, error);
      }
    }
    return result;
  }

  subscribe(target: RouteTarget, listener: RoutedListener): () => void {
    const listeners = this.listeners.get(target) ?? new Set<RoutedListener>();
    listeners.add(listener);
    this.listeners.set(target, listeners);

    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.listeners.delete(target);
      }
    };
  }

  private fail(code: RouteErrorCode): RouteResult {
    console.error(`[event-router] dropped message: ${code}`);
    return { ok: false, code };
  }
}
