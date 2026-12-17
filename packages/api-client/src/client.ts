import {
  isApiErrorResponse,
  resolveRestRequest,
  UiServerMessageSchema,
  type UiEventChannel,
  type UiEventPayload,
} from '@openscout/api-schema';

import { ApiError } from './error.ts';
import { createOperations, type ApiOperations } from './operations.ts';

export interface ApiSocketLike {
  readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export interface ApiClientOptions {
  /** Optional origin prefix, useful when the client is used outside a same-origin browser page. */
  baseUrl?: string | undefined;
  fetchImpl?: typeof fetch | undefined;
  createSocket?: ((url: string) => ApiSocketLike) | undefined;
  location?: { protocol: string; host: string } | undefined;
  onReconnect?: (() => void) | undefined;
}

export interface ApiClient extends ApiOperations {
  on<K extends UiEventChannel>(
    event: K,
    listener: (payload: UiEventPayload<K>) => void,
  ): () => void;
  dispose(): void;
}

const SOCKET_OPEN = 1;
type AnyListener = (payload: unknown) => void;

function defaultLocation(): { protocol: string; host: string } {
  if (typeof window !== 'undefined') {
    return { protocol: window.location.protocol, host: window.location.host };
  }
  return { protocol: 'http:', host: '127.0.0.1:47831' };
}

function defaultSocket(url: string): ApiSocketLike {
  return new WebSocket(url) as unknown as ApiSocketLike;
}

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  const fetchImpl =
    options.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  const baseUrl = options.baseUrl?.replace(/\/$/u, '') ?? '';
  const createSocket = options.createSocket ?? defaultSocket;
  const location = options.location ?? defaultLocation();

  const request = async <TOutput>(channel: string, input: unknown): Promise<TOutput> => {
    const spec = resolveRestRequest(channel, input);
    const url = new URL(spec.path, 'http://localhost');
    if (spec.query !== undefined) {
      for (const [key, value] of Object.entries(spec.query)) {
        if (value === undefined || value === null) continue;
        const serialized = Array.isArray(value) ? value.join(',') : String(value);
        if (serialized.length > 0) url.searchParams.set(key, serialized);
      }
    }
    const headers: Record<string, string> = { 'x-openscout-client': 'web' };
    const init: RequestInit = {
      method: spec.method,
      credentials: 'same-origin',
      headers,
    };
    if (spec.body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(spec.body);
    }
    const response = await fetchImpl(`${baseUrl}${url.pathname}${url.search}`, init);
    if (response.status === 204) {
      return undefined as TOutput;
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      throw new ApiError({
        code: response.status === 401 ? 'AUTH_STATE_MISMATCH' : 'INTERNAL_ERROR',
        message:
          response.status === 401
            ? 'Not authenticated. Run "openscout status" to get the login URL.'
            : `Daemon request failed with status ${response.status}`,
        retryable: false,
      });
    }
    if (!response.ok) {
      if (isApiErrorResponse(parsed)) {
        throw new ApiError(parsed.error);
      }
      throw new ApiError({
        code: response.status === 401 ? 'AUTH_STATE_MISMATCH' : 'INTERNAL_ERROR',
        message:
          response.status === 401
            ? 'Not authenticated. Run "openscout status" to get the login URL.'
            : `Daemon request failed with status ${response.status}`,
        retryable: false,
      });
    }
    return parsed as TOutput;
  };

  const listeners = new Map<string, Set<AnyListener>>();
  let socket: ApiSocketLike | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectDelayMs = 1_000;
  let everConnected = false;
  let disposed = false;

  function dispatch(event: string, payload: unknown): void {
    const set = listeners.get(event);
    if (set === undefined) return;
    for (const listener of [...set]) {
      try {
        listener(payload);
      } catch {
        // A listener failure must not break other subscribers.
      }
    }
  }

  function socketUrl(): string {
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${location.host}/ws/ui`;
  }

  function scheduleReconnect(): void {
    if (disposed || reconnectTimer !== undefined || listeners.size === 0) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connectSocket();
    }, reconnectDelayMs);
    reconnectDelayMs = Math.min(reconnectDelayMs * 2, 30_000);
  }

  function connectSocket(): void {
    if (disposed || listeners.size === 0) return;
    if (socket !== undefined && (socket.readyState === 0 || socket.readyState === SOCKET_OPEN))
      return;
    let nextSocket: ApiSocketLike;
    try {
      nextSocket = createSocket(socketUrl());
    } catch {
      scheduleReconnect();
      return;
    }
    socket = nextSocket;
    nextSocket.onopen = () => {
      reconnectDelayMs = 1_000;
      if (everConnected) options.onReconnect?.();
      everConnected = true;
    };
    nextSocket.onmessage = (event: MessageEvent) => {
      let message: unknown;
      try {
        message = typeof event.data === 'string' ? JSON.parse(event.data) : undefined;
      } catch {
        return;
      }
      const parsed = UiServerMessageSchema.safeParse(message);
      if (!parsed.success) return;
      if (parsed.data.type === 'event') {
        dispatch(parsed.data.event, parsed.data.payload);
      }
    };
    nextSocket.onclose = () => {
      if (socket === nextSocket) socket = undefined;
      scheduleReconnect();
    };
    nextSocket.onerror = () => {
      // onclose follows and schedules the reconnect.
    };
  }

  function on<K extends UiEventChannel>(
    event: K,
    listener: (payload: UiEventPayload<K>) => void,
  ): () => void {
    let set = listeners.get(event);
    if (set === undefined) {
      set = new Set();
      listeners.set(event, set);
    }
    const wrapped = listener as unknown as AnyListener;
    set.add(wrapped);
    connectSocket();
    return () => {
      const current = listeners.get(event);
      if (current === undefined) return;
      current.delete(wrapped);
      if (current.size === 0) listeners.delete(event);
    };
  }

  function dispose(): void {
    disposed = true;
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
    socket?.close();
    socket = undefined;
    listeners.clear();
  }

  return {
    ...createOperations(request),
    on,
    dispose,
  };
}
