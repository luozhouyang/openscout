import { apiClient } from '../lib/api-client';
import type { AgentSession } from '@openscout/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';

import { saveChatPreferences } from '../features/agent/chat-preferences';
import { Conversation } from '../features/research/conversation';
import type { ComposerSelection } from '../features/research/composer';
import { SessionRail } from '../features/research/session-rail';
import { useApiQuery } from '../hooks/use-api-query';
import { subscribeIpcEvent } from '../lib/ipc';

interface PendingSession {
  id: string;
  prompt: string;
}

/** How often the rail re-reads the session list while a new session settles. */
const PENDING_REFRESH_INTERVAL_MS = 500;
/** Stops polling after ~10s; the run-updated event still refreshes afterwards. */
const PENDING_REFRESH_ATTEMPTS = 20;

/**
 * Reads the selected session from `#/research?session=<id>`. The router already
 * strips the query for matching; this is the only place that parses it.
 */
export function readResearchSessionId(hash: string): string | undefined {
  const query = hash.split('?')[1] ?? '';
  const id = new URLSearchParams(query).get('session');
  return id === null || id.length === 0 ? undefined : id;
}

function useLocationHash(): string {
  const [hash, setHash] = useState(() =>
    typeof window === 'undefined' ? '' : window.location.hash,
  );

  useEffect(() => {
    const onChange = (): void => {
      setHash(window.location.hash);
    };
    window.addEventListener('hashchange', onChange);
    return () => {
      window.removeEventListener('hashchange', onChange);
    };
  }, []);

  return hash;
}

/**
 * The single research entry point: a session rail beside one conversation.
 * There are no task panels or forms; a new session starts from the composer and
 * every run detail lives inline in the conversation header.
 */
export function ResearchPage() {
  const hash = useLocationHash();
  const selectedId = readResearchSessionId(hash);
  const [pending, setPending] = useState<PendingSession | null>(null);
  // Synchronous double-submit guard: state only updates after a render, so two
  // Enter presses in the same tick would otherwise create two sessions.
  const creatingRef = useRef(false);
  const sessionsQuery = useApiQuery('agent.listSessions');
  const providersQuery = useApiQuery('ai.listProviders');
  const refreshSessions = sessionsQuery.refetch;

  // A run update changes the rail's status dot and activity copy.
  useEffect(
    () =>
      subscribeIpcEvent('research.run.updated', () => {
        void refreshSessions();
      }),
    [refreshSessions],
  );

  const sessions = sessionsQuery.data ?? [];

  // The optimistic entry retires only once the backend lists the same id, so a
  // stale refetch can never make a freshly created session vanish from the rail.
  useEffect(() => {
    if (pending === null || !sessions.some((session) => session.id === pending.id)) {
      return;
    }
    setPending(null);
    creatingRef.current = false;
  }, [pending, sessions]);

  // Session creation happens inside the chat transport, which has no renderer
  // event. Poll the list briefly after starting until the new id appears.
  useEffect(() => {
    if (pending === null) {
      return;
    }
    let attempts = 0;
    const timer = window.setInterval(() => {
      attempts += 1;
      if (attempts > PENDING_REFRESH_ATTEMPTS) {
        window.clearInterval(timer);
        return;
      }
      void refreshSessions();
    }, PENDING_REFRESH_INTERVAL_MS);
    return () => {
      window.clearInterval(timer);
    };
  }, [pending, refreshSessions]);

  const optimistic = useMemo<AgentSession | undefined>(() => {
    if (pending === null || sessions.some((session) => session.id === pending.id)) {
      return undefined;
    }
    return {
      id: pending.id,
      goal: pending.prompt,
      status: 'active',
      createdAt: new Date().toISOString(),
      metadata: {},
    };
  }, [pending, sessions]);
  const items = optimistic === undefined ? sessions : [optimistic, ...sessions];
  const activeId = selectedId ?? pending?.id;
  const activeSession = items.find((session) => session.id === activeId);

  const navigate = (id: string | undefined): void => {
    const next = id === undefined ? '#/research' : `#/research?session=${encodeURIComponent(id)}`;
    if (window.location.hash !== next) {
      window.location.hash = next;
    }
  };

  // A deep link or a reload can point at a session that was never persisted
  // (for example an optimistic id from a closed window). Drop it once the rail
  // has the real list instead of querying a row that does not exist.
  useEffect(() => {
    if (selectedId === undefined || sessionsQuery.data === undefined) {
      return;
    }
    if (pending?.id === selectedId || sessions.some((session) => session.id === selectedId)) {
      return;
    }
    creatingRef.current = false;
    setPending(null);
    window.location.hash = '#/research';
  }, [pending, selectedId, sessions, sessionsQuery.data]);

  const startResearch = (text: string, selection: ComposerSelection): void => {
    if (creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    const sessionId = crypto.randomUUID();
    saveChatPreferences(sessionId, selection);
    setPending({ id: sessionId, prompt: text });
    navigate(sessionId);
    // The session row is written by `agent.chat.start`; the first of these
    // refetches usually lands after that write, the polling effect covers the
    // rest until the id shows up in the list.
    void refreshSessions();
  };

  return (
    <div className="flex min-h-0 flex-1">
      <SessionRail
        sessions={items}
        selectedId={activeId}
        isLoading={sessionsQuery.isLoading}
        error={sessionsQuery.error?.message ?? null}
        onSelect={(id) => {
          // Clicking the optimistic entry must not drop it before the list
          // confirms the same session.
          if (id !== pending?.id) {
            setPending(null);
            creatingRef.current = false;
          }
          navigate(id);
        }}
        onCreate={() => {
          setPending(null);
          creatingRef.current = false;
          navigate(undefined);
        }}
        onRefresh={sessionsQuery.refetch}
        onDeleted={(id) => {
          if (activeId === id) {
            setPending(null);
            creatingRef.current = false;
            navigate(undefined);
          }
        }}
      />
      <Conversation
        sessionId={activeId}
        session={activeSession}
        initialPrompt={pending !== null && pending.id === activeId ? pending.prompt : undefined}
        isPending={pending !== null && pending.id === activeId}
        providers={providersQuery.data}
        onSettled={refreshSessions}
        onStart={startResearch}
      />
    </div>
  );
}
