import { useChat } from '@ai-sdk/react';
import type { AiProvider, ReasoningEffort } from '@openscout/contracts';
import { resolveReasoningEffort } from '@openscout/contracts';
import { Alert, AlertDescription, AlertTitle } from '@openscout/ui/components/alert';
import { Button } from '@openscout/ui/components/button';
import { Textarea } from '@openscout/ui/components/textarea';
import type { ChatStatus, ChatTransport } from 'ai';
import { isToolUIPart, lastAssistantMessageIsCompleteWithApprovalResponses } from 'ai';
import { CircleAlert, Square } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

import { useT, type TranslateFunction } from '../../i18n/hooks';
import { apiClient } from '../../lib/api-client';
import { IpcChatTransport, type AgentChatInvoke } from '../../lib/chat-transport';
import { subscribeIpcEvent } from '../../lib/ipc';
import { ResearchToolPart } from '../research/messages/tool-row';
import { loadChatPreferences, saveChatPreferences } from './chat-preferences';
import { MessageParts } from './message-parts';
import { ModelSelector } from './model-selector';
import type { ToolApprovalHandler, ToolApprovalResponse } from './tool-approval';
import type { AgentToolPart } from './transcript-items';
import type { AgentUIMessage } from './types';
import { useStickToBottom } from './use-stick-to-bottom';

function statusHint(
  status: string,
  approvalPending: boolean,
  noProvider: boolean,
  t: TranslateFunction,
): string {
  if (noProvider) {
    return t('agent.chat.status.noProvider');
  }

  if (approvalPending) {
    return t('agent.chat.status.approvalPending');
  }

  switch (status) {
    case 'submitted':
      return t('agent.chat.status.thinking');
    case 'streaming':
      return t('agent.chat.status.responding');
    default:
      return t('agent.chat.status.idle');
  }
}

function roleLabel(role: AgentUIMessage['role'], t: TranslateFunction): string {
  switch (role) {
    case 'user':
      return t('agent.chat.role.user');
    case 'assistant':
      return t('agent.chat.role.assistant');
    case 'system':
      return t('agent.chat.role.system');
  }
}

function AgentMessage({
  message,
  onApprovalResponse,
  stopped,
  streaming,
  renderToolPart,
}: {
  message: AgentUIMessage;
  onApprovalResponse: ToolApprovalHandler;
  stopped: boolean;
  streaming: boolean;
  renderToolPart?: ((part: AgentToolPart) => ReactNode) | undefined;
}) {
  const t = useT();

  return (
    <article className="flex flex-col gap-2 rounded-xl bg-card px-4 py-3 ring-1 ring-foreground/10">
      <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
        {roleLabel(message.role, t)}
      </p>
      <MessageParts
        message={message}
        onApprovalResponse={onApprovalResponse}
        streaming={streaming}
        {...(renderToolPart === undefined ? {} : { renderToolPart })}
      />
      {stopped ? (
        <p role="status" className="text-xs text-muted-foreground">
          {t('agent.chat.stopped')}
        </p>
      ) : null}
    </article>
  );
}

/** Imperative surface handed to a caller-supplied composer. */
export interface AgentChatComposerApi {
  /** Raw chat status, for the composer's submit/stop affordance. */
  status: ChatStatus;
  /** A request is submitted or streaming. */
  busy: boolean;
  /** A tool call waits for the user's approval. */
  approvalPending: boolean;
  /** The provider list is present but has no enabled entry. */
  noProvider: boolean;
  /** Sends one message; resolves true on success and false when rejected. */
  send: (text: string) => Promise<boolean>;
  /** Aborts the local stream and cancels the run on the main process. */
  stop: () => void;
}

export interface AgentChatProps {
  sessionId: string;
  /**
   * History loaded by the route, applied as the chat's initial state. A late
   * array (loaded after mount, e.g. while `agent.getSession` resolves) is also
   * synced once when the chat is idle, so rendering immediately is supported;
   * mounting after the load or keying by session id remain valid approaches.
   */
  initialMessages?: AgentUIMessage[];
  /**
   * First user message sent automatically once the chat is idle and empty.
   * Used by the new-research route to hand the goal to a freshly created
   * session. A ref guards it so React StrictMode-style double effects cannot
   * submit the same prompt twice.
   */
  initialPrompt?: string;
  /**
   * Enabled providers to offer in the composer footer. Omit to hide the
   * selector entirely (tests, legacy callers) and to skip provider gating.
   */
  providers?: AiProvider[] | undefined;
  /**
   * Optional transport override. Routes use the IPC transport; tests and
   * Storybook-style harnesses can pass a local fake without touching the
   * bridge.
   */
  transport?: ChatTransport<AgentUIMessage>;
  /**
   * Whether `useChat` should resume an in-flight run on mount (default true).
   * Deep links and reloads rely on this; tests that need a quiet chat can pass
   * `false`.
   */
  resume?: boolean;
  /**
   * Replaces the built-in composer with a caller-rendered one. Routes use this
   * to share one AI Elements composer between the empty state and an existing
   * session; omit it to keep the built-in textarea (tests, legacy callers).
   */
  renderComposer?: ((api: AgentChatComposerApi) => ReactNode) | undefined;
  /**
   * Cancels the active run on the main process when Stop is clicked. The local
   * stream is always aborted; this closes the persisted run as well.
   */
  onStop?: (() => void) | undefined;
  /** Fires when a streamed run settles, so the host can refetch run state. */
  onSettled?: (() => void) | undefined;
  /**
   * Overrides research tool rendering. Routes normally omit it and let the
   * built-in research cards below render.
   */
  renderToolPart?: ((part: AgentToolPart) => ReactNode) | undefined;
  /** Writes a suggested prompt into the route's composer. */
  onComposerSuggestion?: ((text: string) => void) | undefined;
  /** Sends a card's follow-up request; defaults to this chat's own send. */
  onAskAgent?: ((text: string) => void) | undefined;
}

/**
 * Streaming research conversation for one agent session. The chat stream is
 * multiplexed through the desktop IPC bridge; message rendering delegates to
 * `MessageParts` so tool calls and plan/evidence data parts share one layout.
 */
export function AgentChat({
  sessionId,
  initialMessages,
  initialPrompt,
  providers,
  transport,
  resume = true,
  renderComposer,
  onStop,
  onSettled,
  renderToolPart,
  onComposerSuggestion,
  onAskAgent,
}: AgentChatProps) {
  const t = useT();
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [preferences, setPreferences] = useState(() => loadChatPreferences(sessionId));
  const [stoppedMessageId, setStoppedMessageId] = useState<string | undefined>(undefined);
  // Synchronous guard: `status`/`sending` only update after a render, so two
  // submits fired in the same tick need a ref to be rejected.
  const sendingRef = useRef(false);
  // `Chat.sendMessage` reports transport failures through `status`/`error`
  // instead of rejecting, so the error callback records them for the composer.
  const sendFailedRef = useRef(false);
  // History sync is applied at most once per (sessionId, initialMessages) pair.
  const appliedHistoryRef = useRef<{
    sessionId: string;
    messages: AgentUIMessage[];
  } | null>(null);
  // The route-supplied prompt is sent exactly once per mount.
  const initialPromptSentRef = useRef(false);

  const ipcTransport = useMemo(
    () =>
      new IpcChatTransport({
        invoke: ((channel: string, input: never) => {
          switch (channel) {
            case 'agent.chat.start':
              return apiClient.agent.chat.start(input);
            case 'agent.chat.cancel':
              return apiClient.agent.chat.cancel(input);
            case 'agent.chat.reconnect':
              return apiClient.agent.chat.reconnect(input);
            default:
              return Promise.reject(new Error(`Unknown agent chat operation: ${channel}`));
          }
        }) as AgentChatInvoke,
        subscribe: subscribeIpcEvent,
        sessionId,
      }),
    [sessionId],
  );

  const chat = useChat<AgentUIMessage>({
    id: sessionId,
    transport: transport ?? ipcTransport,
    throttle: 50,
    resume,
    ...(initialMessages === undefined ? {} : { messages: initialMessages }),
    // After the user answers a tool approval, replay the message so the agent
    // can continue. The hook owns the follow-up request; no IPC is hand-rolled.
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    onError: () => {
      sendFailedRef.current = true;
    },
  });

  const { messages, status, setMessages, sendMessage, addToolApprovalResponse } = chat;
  const { ref: transcriptRef, atBottom, scrollToBottom } = useStickToBottom(messages);

  // A route can reuse this component for a different session without
  // remounting it. The once-only guards and the composer belong to the old
  // conversation, so they are reset when the session id changes. Declared
  // before the history/prompt effects so it runs first in the same commit.
  const previousSessionRef = useRef(sessionId);
  useEffect(() => {
    if (previousSessionRef.current === sessionId) {
      return;
    }

    previousSessionRef.current = sessionId;
    initialPromptSentRef.current = false;
    appliedHistoryRef.current = null;
    sendingRef.current = false;
    sendFailedRef.current = false;
    setInput('');
    setSending(false);
    setPreferences(loadChatPreferences(sessionId));
    setStoppedMessageId(undefined);
  }, [sessionId]);

  // The provider/model picker persists per session; an unknown or disabled
  // selection falls back to the first enabled provider.
  const enabledProviders = useMemo(
    () => (providers ?? []).filter((provider) => provider.enabled),
    [providers],
  );
  const selectedProvider =
    enabledProviders.find((provider) => provider.id === preferences.providerId) ??
    enabledProviders[0];
  const effectiveReasoning =
    selectedProvider === undefined
      ? undefined
      : resolveReasoningEffort(selectedProvider.kind, preferences.reasoning);

  // The body every request (submit, initial prompt, approval resume) carries so
  // the main process runs on the provider the user picked.
  const selection = useMemo(
    () => ({
      ...(selectedProvider === undefined ? {} : { providerId: selectedProvider.id }),
      ...(effectiveReasoning === undefined ? {} : { reasoning: effectiveReasoning }),
    }),
    [selectedProvider, effectiveReasoning],
  );

  // `useChat` memoizes its `Chat` on `id` and only reads `messages` at
  // construction. History that arrives after mount on the same id would be
  // dropped, so apply it once the chat is idle. Never overwrite a conversation
  // that already has messages (a live stream or an earlier sync).
  useEffect(() => {
    if (initialMessages === undefined || status !== 'ready' || messages.length > 0) {
      return;
    }

    const applied = appliedHistoryRef.current;
    if (applied?.sessionId === sessionId && applied.messages === initialMessages) {
      return;
    }

    appliedHistoryRef.current = { sessionId, messages: initialMessages };
    setMessages(initialMessages);
  }, [initialMessages, messages.length, sessionId, setMessages, status]);

  // Send the route's initial prompt once the chat is ready and empty. The
  // emptiness check protects a conversation the chat was constructed with
  // (`initialMessages` is applied at construction, so it is never overwritten);
  // it is not a general precedence rule — history passed *after* mount is not a
  // supported partner for `initialPrompt`, since both effects race on the same
  // idle chat. Routes that pass a prompt mount a fresh, empty session.
  useEffect(() => {
    if (initialPrompt === undefined || initialPromptSentRef.current) {
      return;
    }
    const text = initialPrompt.trim();
    if (text === '' || status !== 'ready' || messages.length > 0) {
      return;
    }

    initialPromptSentRef.current = true;
    sendFailedRef.current = false;
    void sendMessage({ text }, { body: selection }).catch(() => {
      // The hook surfaces transport failures through `error`; nothing to do.
    });
  }, [initialPrompt, messages.length, selection, sendMessage, status]);

  const handleApprovalResponse = (response: ToolApprovalResponse): Promise<void> =>
    // The hook updates the message part and, with `sendAutomaticallyWhen`,
    // issues the follow-up request itself. The request options carry the same
    // provider/reasoning selection so the resumed run does not fall back to the
    // default provider.
    Promise.resolve(
      addToolApprovalResponse({
        id: response.id,
        approved: response.approved,
        ...(response.reason === undefined ? {} : { reason: response.reason }),
        options: { body: selection },
      }),
    ).catch(() => {
      // Errors surface through the chat's `error` state.
    });

  const busy = status === 'submitted' || status === 'streaming';
  // Only the last assistant message can still be receiving chunks; every other
  // message is settled history. `submitted` means the first chunk has not
  // arrived, so nothing is streaming yet. The same id marks the message Stop
  // interrupted.
  const lastAssistantId = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message?.role === 'assistant') {
        return message.id;
      }
    }
    return undefined;
  }, [messages]);
  const streamingMessageId = status === 'streaming' ? lastAssistantId : undefined;
  // While a tool call waits for the user, the agent cannot accept another
  // message: the composer is disabled until the approval is answered.
  const approvalPending = messages.some((message) =>
    message.parts.some(
      (part) =>
        isToolUIPart(part) &&
        part.state === 'approval-requested' &&
        // Only an answerable approval may block the composer; a malformed part
        // with no id would otherwise disable input forever.
        typeof part.approval?.id === 'string',
    ),
  );
  // `providers` is optional: undefined means "selection not offered", while an
  // empty list means the user has no enabled provider to run.
  const noProvider = providers !== undefined && enabledProviders.length === 0;

  // A caller-rendered composer can run its own model picker; preferences are
  // therefore read at send time so the body matches the latest selection
  // instead of the one captured at mount.
  const readSelection = (): typeof selection => {
    const current = loadChatPreferences(sessionId);
    const provider =
      enabledProviders.find((candidate) => candidate.id === current.providerId) ??
      enabledProviders[0];
    const reasoning =
      provider === undefined ? undefined : resolveReasoningEffort(provider.kind, current.reasoning);
    return {
      ...(provider === undefined ? {} : { providerId: provider.id }),
      ...(reasoning === undefined ? {} : { reasoning }),
    };
  };

  /**
   * Sends one message and reports whether it went out. The synchronous guard
   * mirrors the built-in form: a second call in the same tick is rejected
   * before the status update lands.
   */
  const send = async (text: string): Promise<boolean> => {
    const trimmed = text.trim();
    if (trimmed === '' || busy || approvalPending || noProvider || sendingRef.current) {
      return false;
    }

    sendingRef.current = true;
    setSending(true);
    setStoppedMessageId(undefined);
    sendFailedRef.current = false;

    try {
      await chat.sendMessage({ text: trimmed }, { body: readSelection() });
      // The hook reports transport failures through its error callback, so a
      // resolved promise alone is not success.
      return !sendFailedRef.current;
    } catch {
      return false;
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  // Research cards ask for follow-up work; by default the request goes out
  // through the same send path as the composer, so no IPC is hand-rolled.
  const askAgent =
    onAskAgent ??
    ((text: string) => {
      void send(text);
    });
  const toolPartView =
    renderToolPart ??
    ((part: AgentToolPart) => (
      <ResearchToolPart
        part={part}
        onComposerSuggestion={onComposerSuggestion}
        onAskAgent={askAgent}
      />
    ));

  // The persisted session status only changes in the main process. Refresh the
  // host's run state when a run starts and when it settles (naturally or via
  // Stop); otherwise the header's status and Stop button lag behind.
  const wasBusyRef = useRef(false);
  useEffect(() => {
    const running = status === 'submitted' || status === 'streaming';
    if (running !== wasBusyRef.current) {
      onSettled?.();
    }
    wasBusyRef.current = running;
  }, [onSettled, status]);

  const stop = (): void => {
    // Stop is also the host's only way to abort a run it believes is live but
    // this chat has already settled locally (for example after a reconnect
    // gap), so the main-process cancel must fire even when `busy` is false.
    if (busy) {
      setStoppedMessageId(lastAssistantId);
      void chat.stop();
    }
    onStop?.();
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const text = input.trim();
    if (text === '') {
      return;
    }

    // Keep the composer text while the request is in flight; it is cleared
    // only once the exchange succeeds.
    void send(text).then((sent) => {
      if (sent) {
        setInput('');
      }
    });
  };

  return (
    <section className="flex flex-col gap-4" aria-label={t('agent.chat.aria.conversation')}>
      <div
        ref={transcriptRef}
        className="flex max-h-[70vh] flex-col gap-3 overflow-y-auto pe-1"
        role="log"
        aria-label={t('agent.chat.aria.transcript')}
      >
        {messages.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('agent.chat.empty')}</p>
        ) : (
          messages.map((message) => (
            <AgentMessage
              key={message.id}
              message={message}
              onApprovalResponse={handleApprovalResponse}
              stopped={stoppedMessageId === message.id}
              streaming={message.id === streamingMessageId}
              renderToolPart={toolPartView}
            />
          ))
        )}
      </div>

      {atBottom ? null : (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="self-end"
          onClick={scrollToBottom}
        >
          {t('agent.chat.jumpToLatest')}
        </Button>
      )}

      {chat.error === undefined ? null : (
        <Alert variant="destructive">
          <CircleAlert />
          <AlertTitle>{t('agent.chat.error.title')}</AlertTitle>
          <AlertDescription>
            {chat.error.message === '' ? t('agent.chat.error.fallback') : chat.error.message}
          </AlertDescription>
        </Alert>
      )}

      {renderComposer === undefined ? (
        <form
          className="flex flex-col gap-2 rounded-xl bg-card p-4 ring-1 ring-foreground/10"
          onSubmit={submit}
        >
          <Textarea
            aria-label={t('agent.chat.composer.label')}
            placeholder={t('agent.chat.composer.placeholder')}
            value={input}
            disabled={busy || sending || approvalPending}
            onChange={(event) => {
              setInput(event.target.value);
            }}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-xs text-muted-foreground">
              {statusHint(status, approvalPending, noProvider, t)}
            </p>
            <div className="flex items-center gap-2">
              {providers === undefined ? null : (
                <ModelSelector
                  providers={providers}
                  providerId={selectedProvider?.id}
                  reasoning={preferences.reasoning}
                  onProviderChange={(next) => {
                    const nextPreferences = { ...preferences, providerId: next };
                    setPreferences(nextPreferences);
                    saveChatPreferences(sessionId, nextPreferences);
                  }}
                  onReasoningChange={(next: ReasoningEffort) => {
                    const nextPreferences = { ...preferences, reasoning: next };
                    setPreferences(nextPreferences);
                    saveChatPreferences(sessionId, nextPreferences);
                  }}
                />
              )}
              {busy && !approvalPending ? (
                <Button type="button" variant="outline" size="sm" onClick={stop}>
                  <Square aria-hidden="true" />
                  {t('agent.chat.stop')}
                </Button>
              ) : null}
              <Button
                type="submit"
                size="sm"
                disabled={busy || sending || approvalPending || noProvider || input.trim() === ''}
              >
                {t('agent.chat.send')}
              </Button>
            </div>
          </div>
        </form>
      ) : (
        renderComposer({ status, busy, approvalPending, noProvider, send, stop })
      )}
    </section>
  );
}
