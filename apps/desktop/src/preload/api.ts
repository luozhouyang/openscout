import type {
  AgentChatCancelInput,
  AgentChatReconnectInput,
  AgentChatStartInput,
  AgentSessionIdInput,
  IpcChannel,
  IpcEventChannel,
  IpcEventPayload,
  IpcInput,
  IpcOutput,
  RespondPairingInput,
} from '@product-scout/contracts';

/** Browser-side shape of Electron's `ipcRenderer`; injected for testability. */
export interface IpcRendererLike {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
  removeListener(channel: string, listener: (event: unknown, ...args: unknown[]) => void): unknown;
}

export interface ProductIntelligenceApi {
  invoke<K extends IpcChannel>(channel: K, input: IpcInput<K>): Promise<IpcOutput<K>>;
  on<K extends IpcEventChannel>(
    event: K,
    listener: (payload: IpcEventPayload<K>) => void,
  ): () => void;
  /** Backwards-compatible convenience wrapper over `invoke('app.getInfo')`. */
  app: {
    getInfo: () => Promise<IpcOutput<'app.getInfo'>>;
  };
  /** Typed extension/channel helpers; `invoke` remains the generic path. */
  extension: {
    getStatus: () => Promise<IpcOutput<'extension.getStatus'>>;
    revokePairing: () => Promise<IpcOutput<'extension.revokePairing'>>;
    respondPairing: (input: RespondPairingInput) => Promise<IpcOutput<'extension.respondPairing'>>;
    openStorePage: () => Promise<IpcOutput<'extension.openStorePage'>>;
  };
  /** Typed update helpers; `invoke` remains the generic path. */
  update: {
    getStatus: () => Promise<IpcOutput<'update.getStatus'>>;
    check: () => Promise<IpcOutput<'update.check'>>;
    install: () => Promise<IpcOutput<'update.install'>>;
    openReleasePage: () => Promise<IpcOutput<'update.openReleasePage'>>;
  };
  /** Typed agent chat helpers; `invoke` remains the generic path. */
  agent: {
    chat: {
      start: (input: AgentChatStartInput) => Promise<IpcOutput<'agent.chat.start'>>;
      cancel: (input: AgentChatCancelInput) => Promise<IpcOutput<'agent.chat.cancel'>>;
      reconnect: (input: AgentChatReconnectInput) => Promise<IpcOutput<'agent.chat.reconnect'>>;
    };
    listSessions: () => Promise<IpcOutput<'agent.listSessions'>>;
    getSession: (input: AgentSessionIdInput) => Promise<IpcOutput<'agent.getSession'>>;
  };
  /** Typed social capture helpers; `invoke` remains the generic path. */
  social: {
    startCapture: (
      input: IpcInput<'social.startCapture'>,
    ) => Promise<IpcOutput<'social.startCapture'>>;
    startSession: (
      input: IpcInput<'social.startSession'>,
    ) => Promise<IpcOutput<'social.startSession'>>;
    cancelCapture: (
      input: IpcInput<'social.cancelCapture'>,
    ) => Promise<IpcOutput<'social.cancelCapture'>>;
    getCapture: (input: IpcInput<'social.getCapture'>) => Promise<IpcOutput<'social.getCapture'>>;
    listCaptures: (
      input?: IpcInput<'social.listCaptures'>,
    ) => Promise<IpcOutput<'social.listCaptures'>>;
    listPosts: (input: IpcInput<'social.listPosts'>) => Promise<IpcOutput<'social.listPosts'>>;
    listComments: (
      input: IpcInput<'social.listComments'>,
    ) => Promise<IpcOutput<'social.listComments'>>;
    /** Subscribes to live run summaries; returns an unsubscribe function. */
    onCaptureUpdated: (
      listener: (payload: IpcEventPayload<'social.capture.updated'>) => void,
    ) => () => void;
  };
}

/**
 * The only surface exposed to the renderer. No `ipcRenderer`, `require` or
 * `process` object escapes this closure.
 */
export function createApi(ipcRenderer: IpcRendererLike): ProductIntelligenceApi {
  // Do not decode IPC errors here. Electron preserves only `message`, and a
  // class created in the preload world loses its identity across the context
  // bridge. The renderer decodes the marked message exactly once.
  const invoke = <K extends IpcChannel>(channel: K, input: IpcInput<K>): Promise<IpcOutput<K>> =>
    ipcRenderer.invoke(channel, input).then((result) => result as IpcOutput<K>);

  const on = <K extends IpcEventChannel>(
    event: K,
    listener: (payload: IpcEventPayload<K>) => void,
  ): (() => void) => {
    const wrapped = (_event: unknown, payload: unknown): void => {
      listener(payload as IpcEventPayload<K>);
    };
    ipcRenderer.on(event, wrapped);
    return () => {
      ipcRenderer.removeListener(event, wrapped);
    };
  };

  return {
    invoke,
    on,
    app: {
      getInfo: () => invoke('app.getInfo', undefined),
    },
    extension: {
      getStatus: () => invoke('extension.getStatus', undefined),
      revokePairing: () => invoke('extension.revokePairing', undefined),
      respondPairing: (input) => invoke('extension.respondPairing', input),
      openStorePage: () => invoke('extension.openStorePage', undefined),
    },
    update: {
      getStatus: () => invoke('update.getStatus', undefined),
      check: () => invoke('update.check', undefined),
      install: () => invoke('update.install', undefined),
      openReleasePage: () => invoke('update.openReleasePage', undefined),
    },
    agent: {
      chat: {
        start: (input) => invoke('agent.chat.start', input),
        cancel: (input) => invoke('agent.chat.cancel', input),
        reconnect: (input) => invoke('agent.chat.reconnect', input),
      },
      listSessions: () => invoke('agent.listSessions', undefined),
      getSession: (input) => invoke('agent.getSession', input),
    },
    social: {
      startCapture: (input) => invoke('social.startCapture', input),
      startSession: (input) => invoke('social.startSession', input),
      cancelCapture: (input) => invoke('social.cancelCapture', input),
      getCapture: (input) => invoke('social.getCapture', input),
      listCaptures: (input) => invoke('social.listCaptures', input ?? {}),
      listPosts: (input) => invoke('social.listPosts', input),
      listComments: (input) => invoke('social.listComments', input),
      onCaptureUpdated: (listener) => on('social.capture.updated', listener),
    },
  };
}
