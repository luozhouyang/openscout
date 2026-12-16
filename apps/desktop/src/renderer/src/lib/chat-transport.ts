import type {
  AgentChatCancelInput,
  AgentChatReconnectInput,
  AgentChatReconnectOutput,
  AgentChatStartInput,
  AgentStreamEvent,
} from '@openscout/contracts';
import { ReasoningEffortSchema, type ReasoningEffort } from '@openscout/contracts';
import type { ChatTransport, UIMessageChunk } from 'ai';

import type { AgentUIMessage } from '../features/agent/types';

const TERMINAL_CHUNK_TYPES: ReadonlySet<string> = new Set(['finish', 'error', 'abort']);

interface ChatSelection {
  providerId?: string;
  reasoning?: ReasoningEffort;
}

/** Reads the renderer-owned selection out of the request body, ignoring junk. */
export function readChatSelection(body: unknown): ChatSelection {
  if (body === null || typeof body !== 'object') {
    return {};
  }
  const record = body as Record<string, unknown>;
  const providerId =
    typeof record.providerId === 'string' && record.providerId.length > 0
      ? record.providerId
      : undefined;
  const reasoning = ReasoningEffortSchema.safeParse(record.reasoning);
  return {
    ...(providerId === undefined ? {} : { providerId }),
    ...(reasoning.success ? { reasoning: reasoning.data } : {}),
  };
}

/**
 * The subset of the IPC surface the transport needs. Accepts the real
 * `invokeIpc`/`subscribeIpcEvent` functions, but tests can inject fakes so no
 * Electron preload or network is required.
 */
export interface AgentChatInvoke {
  (channel: 'agent.chat.start', input: AgentChatStartInput): Promise<{ runId: string }>;
  (channel: 'agent.chat.cancel', input: AgentChatCancelInput): Promise<{ cancelled: boolean }>;
  (
    channel: 'agent.chat.reconnect',
    input: AgentChatReconnectInput,
  ): Promise<AgentChatReconnectOutput>;
}

export type AgentStreamSubscribe = (
  event: 'agent.stream',
  listener: (payload: AgentStreamEvent) => void,
) => () => void;

export interface IpcChatTransportOptions {
  invoke: AgentChatInvoke;
  subscribe: AgentStreamSubscribe;
  sessionId: string;
}

/**
 * `ChatTransport` that drives `useChat` over the desktop IPC bridge: one
 * `agent.chat.start` invocation per request and one multiplexed `agent.stream`
 * event channel filtered by `runId`.
 */
export class IpcChatTransport implements ChatTransport<AgentUIMessage> {
  /**
   * `agent.chat.reconnect` replays the run from its first chunk, so the chat
   * must reset its streamed message before applying the replayed chunks.
   */
  readonly resumeStreamIsReplay = true;

  constructor(private readonly options: IpcChatTransportOptions) {}

  async sendMessages(
    input: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0],
  ): Promise<ReadableStream<UIMessageChunk>> {
    const runId = crypto.randomUUID();
    // The runtime may report a different id for the started run; cancellation
    // must target whichever id is authoritative at the time it fires.
    let activeRunId: string = runId;
    let startIssued = false;
    const { invoke, subscribe } = this.options;
    // `useChat`'s chat id is the agent session id; fall back to the session id
    // the transport was constructed with.
    const sessionId = input.chatId || this.options.sessionId;
    const abortSignal = input.abortSignal;
    // Correlate on the run id we request plus the id the runtime reports for
    // the started run (normally the same id).
    const runIds = new Set<string>([runId]);

    let controller!: ReadableStreamDefaultController<UIMessageChunk>;
    let unsubscribe: (() => void) | undefined;
    let abortListener: (() => void) | undefined;
    let settled = false;

    const release = (): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      unsubscribe?.();
      unsubscribe = undefined;
      if (abortSignal !== undefined && abortListener !== undefined) {
        abortSignal.removeEventListener('abort', abortListener);
      }
      return true;
    };

    const close = (): void => {
      if (!release()) {
        return;
      }
      try {
        controller.close();
      } catch {
        // The stream may already have been cancelled by its reader.
      }
    };

    const cancelRun = (): void => {
      if (!release()) {
        return;
      }
      // Cancellation is best-effort; a rejected invoke must not surface as an
      // unhandled rejection.
      void invoke('agent.chat.cancel', { sessionId, runId: activeRunId }).catch(() => {});
    };

    const onAbort = (): void => {
      if (!release()) {
        return;
      }
      // A still-reading consumer should finish cleanly; the chat stops reading
      // on abort, in which case closing the controller below is a no-op.
      try {
        controller.close();
      } catch {
        // The stream may already have been cancelled by its reader.
      }
      // Only cancel a run that was actually started; aborting before
      // `agent.chat.start` was issued must not send a spurious cancel.
      if (startIssued) {
        void invoke('agent.chat.cancel', { sessionId, runId: activeRunId }).catch(() => {});
      }
    };

    const stream = new ReadableStream<UIMessageChunk>({
      start: (streamController) => {
        controller = streamController;
      },
      cancel: () => {
        cancelRun();
      },
    });

    // Subscribe before starting the run so no early chunk is missed. The
    // channel is shared by every chat, so ignore chunks from other runs.
    unsubscribe = subscribe('agent.stream', (payload) => {
      if (settled || !runIds.has(payload.runId)) {
        return;
      }
      const chunk = payload.chunk as UIMessageChunk;
      controller.enqueue(chunk);
      if (TERMINAL_CHUNK_TYPES.has(chunk.type)) {
        close();
      }
    });

    if (abortSignal !== undefined) {
      abortListener = onAbort;
      abortSignal.addEventListener('abort', abortListener, { once: true });
      if (abortSignal.aborted) {
        onAbort();
      }
    }

    if (!settled) {
      startIssued = true;
      try {
        const started = await invoke('agent.chat.start', {
          sessionId,
          runId,
          // The contract treats messages as plain records; copy them so the
          // UIMessage interface does not need an index signature.
          messages: input.messages.map((message) => ({ ...message })),
          trigger: input.trigger,
          ...(input.messageId === undefined ? {} : { messageId: input.messageId }),
          ...readChatSelection(input.body),
        });
        activeRunId = started.runId;
        runIds.add(started.runId);
      } catch (error) {
        if (release()) {
          try {
            controller.error(error);
          } catch {
            // The stream may already have been cancelled by its reader.
          }
        }
        throw error;
      }
    }

    return stream;
  }

  async reconnectToStream(
    input: Parameters<ChatTransport<AgentUIMessage>['reconnectToStream']>[0],
  ): Promise<ReadableStream<UIMessageChunk> | null> {
    const result = await this.options.invoke('agent.chat.reconnect', {
      sessionId: input.chatId,
    });
    const runId = result.runId;
    if (runId === undefined) {
      return null;
    }

    const { invoke, subscribe } = this.options;
    // A replay that already contains a terminal chunk describes a finished run:
    // stopping the renderer afterwards must not cancel anything in the main
    // process. Only a replay without a terminal chunk is still live.
    const runEnded = result.chunks.some((chunk) =>
      TERMINAL_CHUNK_TYPES.has((chunk as UIMessageChunk).type),
    );
    const abortSignal = input.abortSignal;
    let controller!: ReadableStreamDefaultController<UIMessageChunk>;
    let unsubscribe: (() => void) | undefined;
    let abortListener: (() => void) | undefined;
    let settled = false;

    const release = (): boolean => {
      if (settled) {
        return false;
      }
      settled = true;
      unsubscribe?.();
      unsubscribe = undefined;
      if (abortSignal !== undefined && abortListener !== undefined) {
        abortSignal.removeEventListener('abort', abortListener);
      }
      return true;
    };

    const close = (): void => {
      if (!release()) {
        return;
      }
      try {
        controller.close();
      } catch {
        // The stream may already have been cancelled by its reader.
      }
    };

    // Stopping a resumed live run must reach the main process; closing only
    // the renderer stream would leave the agent executing. Best-effort: a
    // rejected invoke must not surface as an unhandled rejection.
    const cancelRun = (): void => {
      if (!release()) {
        return;
      }
      if (!runEnded) {
        void invoke('agent.chat.cancel', { sessionId: input.chatId, runId }).catch(() => {});
      }
    };

    const stream = new ReadableStream<UIMessageChunk>({
      start: (streamController) => {
        controller = streamController;

        let terminal = false;
        for (const chunk of result.chunks) {
          const replayed = chunk as UIMessageChunk;
          streamController.enqueue(replayed);
          if (TERMINAL_CHUNK_TYPES.has(replayed.type)) {
            terminal = true;
          }
        }

        // A replay without a terminal chunk is still running; tail the live
        // channel for the same run so the resumed chat keeps updating. The
        // channel is shared, so foreign runs are ignored.
        if (terminal) {
          close();
          return;
        }

        unsubscribe = subscribe('agent.stream', (payload) => {
          if (settled || payload.runId !== runId) {
            return;
          }
          const chunk = payload.chunk as UIMessageChunk;
          controller.enqueue(chunk);
          if (TERMINAL_CHUNK_TYPES.has(chunk.type)) {
            close();
          }
        });
      },
      cancel: () => {
        cancelRun();
      },
    });

    if (abortSignal !== undefined && !settled) {
      const onAbort = (): void => {
        if (!release()) {
          return;
        }
        try {
          controller.close();
        } catch {
          // The stream may already have been cancelled by its reader.
        }
        if (!runEnded) {
          void invoke('agent.chat.cancel', { sessionId: input.chatId, runId }).catch(() => {});
        }
      };
      abortListener = onAbort;
      abortSignal.addEventListener('abort', abortListener, { once: true });
      if (abortSignal.aborted) {
        // The resume request was aborted before this listener existed (for
        // example React StrictMode's cleanup calls `chat.stop()` while
        // `reconnectToStream` is still awaiting IPC). That is not a user
        // Stop for the live run, so close the replayed stream without
        // cancelling it. `useChat` then calls `cancel()` on the already
        // closed stream, which is a no-op. A real abort arriving after
        // registration still goes through `onAbort` and cancels.
        close();
      }
    }

    return stream;
  }
}
