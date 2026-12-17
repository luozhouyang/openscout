import { apiClient } from '../../lib/api-client';
import type { AgentSession, AiProvider } from '@openscout/contracts';
import { Chat } from '@openscout/ui/ai-elements/chat';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AgentChat, type AgentChatComposerApi } from '../agent/agent-chat';
import { toAgentUiMessages } from '../agent/session-messages';
import { useApiQuery } from '../../hooks/use-api-query';
import { useT } from '../../i18n';
import { subscribeIpcEvent } from '../../lib/ipc';
import { Composer, type ComposerSelection, type ComposerSuggestion } from './composer';
import { ResearchEmptyState } from './empty-state';
import { RunHeader } from './run-header';
import { useRunStop } from './use-run-stop';

export interface ConversationProps {
  sessionId?: string | undefined;
  /** Rail/optimistic session; the persisted session query wins when it arrives. */
  session?: AgentSession | undefined;
  initialPrompt?: string | undefined;
  /**
   * True for the optimistic session created by the first composer send. The
   * row is only written when `agent.chat.start` runs, so querying it before
   * that would fail with INVALID_INPUT.
   */
  isPending?: boolean | undefined;
  providers?: AiProvider[] | undefined;
  onStart: (text: string, selection: ComposerSelection) => void;
  /** Called when a run settles or is stopped so the rail/header can refetch. */
  onSettled?: (() => void) | undefined;
}

/**
 * The reading column: a sticky run header over the streaming conversation.
 * With no session it shows the empty state and the new-research composer; with
 * a session it hands the persisted history and live stream to `AgentChat`.
 */
export function Conversation({
  sessionId,
  session,
  initialPrompt,
  isPending = false,
  providers,
  onStart,
  onSettled,
}: ConversationProps) {
  const t = useT();
  const [suggestion, setSuggestion] = useState<ComposerSuggestion | null>(null);
  // Filled by the composer AgentChat renders; research cards use it to send
  // their follow-up request through the same path as typed text.
  const composerApiRef = useRef<AgentChatComposerApi | null>(null);

  // A pending session has no database row yet: `agent.chat.start` writes it on
  // the first send. Enabling these queries early races that write and surfaces
  // INVALID_INPUT for a session the user just asked for.
  const canQuerySession = sessionId !== undefined && !isPending && session !== undefined;
  const sessionQuery = useApiQuery(
    'agent.getSession',
    { sessionId: sessionId ?? '' },
    { enabled: canQuerySession, retry: false },
  );
  const summaryQuery = useApiQuery(
    'research.getSummary',
    { sessionId: sessionId ?? '' },
    { enabled: canQuerySession, retry: false },
  );
  const refreshSummary = summaryQuery.refetch;
  const refreshSession = sessionQuery.refetch;
  // A stale rail entry can still name a row that has since disappeared. The
  // query now resolves `undefined` instead of failing; refresh the list so the
  // route can drop the dead selection and no one keeps asking again.
  const sessionMissing =
    sessionId !== undefined &&
    !isPending &&
    sessionQuery.isSuccess &&
    sessionQuery.data === undefined;
  useEffect(() => {
    if (sessionMissing) {
      onSettled?.();
    }
  }, [onSettled, sessionMissing]);
  // A stopped or finished run changes the persisted session status, which the
  // header and rail read. Nothing else pushes that change to the renderer, so
  // both the stop action and the chat's settle transition refetch it.
  const refreshRunState = useCallback(() => {
    void refreshSession();
    void refreshSummary();
    onSettled?.();
  }, [onSettled, refreshSession, refreshSummary]);
  const { stopping, stopError, stop } = useRunStop(sessionId, refreshRunState);

  // §8.10: a persisted run change invalidates the header's summary query.
  useEffect(
    () =>
      subscribeIpcEvent('research.run.updated', (run) => {
        if (run.sessionId === sessionId) {
          void refreshSummary();
        }
      }),
    [refreshSummary, sessionId],
  );

  if (sessionId === undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <Chat className="min-h-0 flex-1" contentClassName="p-0">
          <ResearchEmptyState
            onPick={(text) => {
              setSuggestion({ text, nonce: Date.now() });
            }}
          />
        </Chat>
        <div className="shrink-0 border-t border-border bg-background p-3">
          <div className="mx-auto w-full max-w-[760px]">
            <Composer
              draftKey="new"
              providers={providers}
              onSend={onStart}
              suggestion={suggestion}
              onSuggestionConsumed={() => {
                setSuggestion(null);
              }}
            />
          </div>
        </div>
      </div>
    );
  }

  const persisted =
    sessionQuery.data?.session.id === sessionId ? sessionQuery.data.messages : undefined;
  const effectiveSession = sessionQuery.data?.session ?? session;
  const summary = summaryQuery.data;
  const objective = summary?.research.objective ?? effectiveSession?.goal ?? initialPrompt;
  // Keep the chat mounted while a known/optimistic session finishes loading
  // its persisted history: unmounting it would drop a live stream.
  const historyLoading =
    initialPrompt === undefined &&
    session === undefined &&
    sessionQuery.isLoading &&
    sessionQuery.data === undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-label={t('research.conversation.aria')}>
      <RunHeader
        objective={objective}
        sessionStatus={effectiveSession?.status}
        researchStatus={summary?.research.status}
        startedAt={summary?.research.createdAt ?? effectiveSession?.createdAt}
        onStop={effectiveSession?.status === 'active' ? stop : undefined}
        stopping={stopping}
        stopError={stopError}
      />

      {historyLoading ? (
        <p className="p-4 text-sm text-muted-foreground">{t('research.conversation.loading')}</p>
      ) : (
        <Chat className="min-h-0 flex-1" contentClassName="p-4">
          <AgentChat
            key={sessionId}
            sessionId={sessionId}
            providers={providers}
            onStop={stop}
            onSettled={refreshRunState}
            {...(persisted === undefined ? {} : { initialMessages: toAgentUiMessages(persisted) })}
            {...(initialPrompt === undefined ? {} : { initialPrompt })}
            onComposerSuggestion={(text) => {
              setSuggestion({ text, nonce: Date.now() });
            }}
            onAskAgent={(text) => {
              const api = composerApiRef.current;
              if (api === null) {
                // No composer yet (first render): keep the request as a draft.
                setSuggestion({ text, nonce: Date.now() });
                return;
              }
              void api.send(text);
            }}
            renderComposer={(api) => {
              composerApiRef.current = api;
              return (
                <Composer
                  draftKey={sessionId}
                  providers={providers}
                  status={api.approvalPending ? 'ready' : api.status}
                  disabled={api.approvalPending || api.noProvider}
                  hint={api.approvalPending ? t('agent.chat.status.approvalPending') : undefined}
                  onSend={(text) => api.send(text)}
                  onStop={api.stop}
                  suggestion={suggestion}
                  onSuggestionConsumed={() => {
                    setSuggestion(null);
                  }}
                />
              );
            }}
          />
        </Chat>
      )}
    </div>
  );
}
