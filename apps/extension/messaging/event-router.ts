import {
  BusinessEnvelopeSchema,
  MessageEnvelopeSchema,
  type BusinessEnvelope,
  type MessageEnvelope,
} from '@openscout/contracts';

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
export type ExecutionRoutedListener = (envelope: BusinessEnvelope) => void;

/**
 * Message types the extension accepts from the desktop app, and where they go.
 *
 * Anything outside this table is dropped; the router never forwards an unknown
 * type towards a UI surface.
 */
export const EXECUTION_MESSAGE_ROUTES: Readonly<Record<string, RouteTarget>> = {
  'task.dispatch': 'dispatcher',
  'execution.dispatch': 'dispatcher',
  'task.cancel': 'dispatcher',
  'task.pause': 'dispatcher',
  'task.resume': 'dispatcher',
  'execution.command': 'dispatcher',
  'result.batch.ack': 'dispatcher',
  'result.batch.reject': 'dispatcher',
  'protocol.error': 'dispatcher',
  'execution.error': 'dispatcher',
};

export type ExecutionRouteResult =
  | { ok: true; target: RouteTarget; envelope: BusinessEnvelope }
  | { ok: false; code: RouteErrorCode };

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
  private readonly executionListeners = new Map<RouteTarget, Set<ExecutionRoutedListener>>();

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

  /** Validates and routes a v2 BusinessEnvelope by messageType. */
  routeExecution(message: unknown): ExecutionRouteResult {
    const parsed = BusinessEnvelopeSchema.safeParse(message);
    if (!parsed.success) {
      return this.failExecution('invalid-envelope');
    }
    const target = EXECUTION_MESSAGE_ROUTES[parsed.data.messageType];
    if (target === undefined) {
      return this.failExecution('unknown-type');
    }
    return { ok: true, target, envelope: parsed.data };
  }

  /** Routes and fans out a v2 BusinessEnvelope to subscribers. */
  dispatchExecution(message: unknown): ExecutionRouteResult {
    const result = this.routeExecution(message);
    if (!result.ok) {
      return result;
    }
    const listeners = this.executionListeners.get(result.target);
    if (listeners === undefined) {
      return result;
    }
    for (const listener of listeners) {
      try {
        listener(result.envelope);
      } catch (error) {
        console.error(`[event-router] ${result.target} execution listener failed`, error);
      }
    }
    return result;
  }

  subscribeExecution(target: RouteTarget, listener: ExecutionRoutedListener): () => void {
    const listeners = this.executionListeners.get(target) ?? new Set<ExecutionRoutedListener>();
    listeners.add(listener);
    this.executionListeners.set(target, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) {
        this.executionListeners.delete(target);
      }
    };
  }

  private fail(code: RouteErrorCode): RouteResult {
    console.error(`[event-router] dropped message: ${code}`);
    return { ok: false, code };
  }

  private failExecution(code: RouteErrorCode): ExecutionRouteResult {
    console.error(`[event-router] dropped execution message: ${code}`);
    return { ok: false, code };
  }
}
