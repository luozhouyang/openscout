import type { AgentGetSessionOutput, AgentSession } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import { Input } from '@openscout/ui/components/input';
import { Plus, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { useT } from '../../i18n';
import { invokeIpc } from '../../lib/ipc';
import { LegacyTasksDialog } from './legacy-tasks-dialog';
import { groupSessions, SessionItem } from './session-item';

const PIN_STORAGE_KEY = 'research.pinnedSessions';

function readPinnedIds(): Set<string> {
  if (typeof window === 'undefined') {
    return new Set();
  }
  try {
    const raw = window.localStorage.getItem(PIN_STORAGE_KEY);
    if (raw === null) {
      return new Set();
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return new Set();
    }
    return new Set(parsed.filter((value): value is string => typeof value === 'string'));
  } catch {
    return new Set();
  }
}

function writePinnedIds(ids: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(PIN_STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Pinning stays in memory when storage is unavailable.
  }
}

function exportFileName(name: string): string {
  const slug = name
    .trim()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
  return `${slug === '' ? 'research' : slug}.md`;
}

function downloadMarkdown(fileName: string, markdown: string): void {
  if (typeof URL.createObjectURL !== 'function') {
    throw new Error('Downloads are unavailable in this environment');
  }
  const blob = new Blob([markdown], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function markdownForSession(
  name: string,
  detail: AgentGetSessionOutput,
  statusLabel: string,
): string {
  const lines = [
    `# ${name}`,
    '',
    `- Status: ${statusLabel}`,
    `- Created: ${detail.session.createdAt}`,
  ];
  for (const message of detail.messages) {
    lines.push('', `## ${message.role}`, '', message.content);
  }
  return `${lines.join('\n')}\n`;
}

export interface SessionRailProps {
  sessions: readonly AgentSession[];
  selectedId?: string | undefined;
  isLoading: boolean;
  error: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRefresh: () => Promise<unknown> | void;
  onDeleted: (id: string) => void;
}

/**
 * Left rail of the research shell: search, new research, date-grouped sessions
 * and the read-only entry point to the legacy collection tasks.
 */
export function SessionRail({
  sessions,
  selectedId,
  isLoading,
  error,
  onSelect,
  onCreate,
  onRefresh,
  onDeleted,
}: SessionRailProps) {
  const t = useT();
  const [search, setSearch] = useState('');
  const [pinnedIds, setPinnedIds] = useState<Set<string>>(readPinnedIds);
  const [nameOverrides, setNameOverrides] = useState<Readonly<Record<string, string>>>({});
  const [legacyOpen, setLegacyOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  const nameOf = (session: AgentSession): string => nameOverrides[session.id] ?? session.goal;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchRef.current?.focus();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        onCreate();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [onCreate]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (query === '') {
      return sessions;
    }
    return sessions.filter((session) => nameOf(session).toLowerCase().includes(query));
  }, [nameOverrides, search, sessions]);

  const groups = groupSessions(filtered, pinnedIds);

  const togglePin = (id: string): void => {
    setPinnedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      writePinnedIds(next);
      return next;
    });
  };

  const renameSession = async (session: AgentSession, name: string): Promise<void> => {
    await invokeIpc('agent.updateSession', { sessionId: session.id, goal: name });
    setNameOverrides((current) => ({ ...current, [session.id]: name }));
    await Promise.resolve(onRefresh());
  };

  const deleteSession = async (session: AgentSession): Promise<boolean> => {
    const result = await invokeIpc('agent.deleteSession', { sessionId: session.id });
    setPinnedIds((current) => {
      if (!current.has(session.id)) {
        return current;
      }
      const next = new Set(current);
      next.delete(session.id);
      writePinnedIds(next);
      return next;
    });
    setNameOverrides((current) => {
      if (!(session.id in current)) {
        return current;
      }
      const next = { ...current };
      delete next[session.id];
      return next;
    });
    if (result.deleted) {
      onDeleted(session.id);
    }
    await Promise.resolve(onRefresh());
    return result.deleted;
  };

  const exportSession = async (session: AgentSession): Promise<void> => {
    const detail = await invokeIpc('agent.getSession', { sessionId: session.id });
    if (detail === undefined) {
      // The row vanished (deleted elsewhere or a stale list); refresh the rail
      // instead of exporting an empty file.
      await Promise.resolve(onRefresh());
      return;
    }
    const name = nameOf(session);
    downloadMarkdown(exportFileName(name), markdownForSession(name, detail, session.status));
  };

  return (
    <aside
      className="flex w-[264px] shrink-0 flex-col border-r border-border bg-muted/20"
      aria-label={t('research.rail.aria')}
    >
      <div className="flex flex-col gap-2 border-b border-border p-3">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            type="search"
            className="pl-8"
            placeholder={t('research.rail.search.placeholder')}
            aria-label={t('research.rail.search.aria')}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </div>
        <Button type="button" size="sm" className="w-full justify-start" onClick={onCreate}>
          <Plus aria-hidden="true" />
          {t('research.rail.new')}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-2">
        {error === null ? null : (
          <div className="flex flex-col gap-1 rounded-md border border-destructive/40 p-2">
            <p className="text-xs font-medium text-destructive">
              {t('research.rail.unavailable.title')}
            </p>
            <p className="text-xs text-muted-foreground">{error}</p>
          </div>
        )}

        {isLoading && sessions.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">{t('research.rail.loading')}</p>
        ) : filtered.length === 0 ? (
          <p className="px-2 py-4 text-xs text-muted-foreground">
            {search.trim() === ''
              ? t('research.rail.empty.title')
              : t('research.rail.empty.search')}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.key} className="flex flex-col gap-1">
              <h2 className="px-1 text-xs font-medium text-muted-foreground">
                {t(group.labelKey)}
              </h2>
              <ul className="flex flex-col gap-1">
                {group.sessions.map((session) => (
                  <li key={session.id}>
                    <SessionItem
                      session={session}
                      name={nameOf(session)}
                      selected={session.id === selectedId}
                      pinned={pinnedIds.has(session.id)}
                      onSelect={() => {
                        onSelect(session.id);
                      }}
                      onTogglePin={() => {
                        togglePin(session.id);
                      }}
                      onRename={async (name) => {
                        await renameSession(session, name);
                      }}
                      onDelete={async () => deleteSession(session)}
                      onExport={async () => {
                        await exportSession(session);
                      }}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>

      <footer className="border-t border-border p-3">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="px-0 text-xs text-muted-foreground"
          onClick={() => {
            setLegacyOpen(true);
          }}
        >
          {t('research.rail.legacy')}
        </Button>
      </footer>

      <LegacyTasksDialog
        open={legacyOpen}
        onOpenChange={(open) => {
          setLegacyOpen(open);
        }}
      />
    </aside>
  );
}
