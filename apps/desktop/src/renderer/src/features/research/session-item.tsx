import type { AgentSession, AgentSessionStatus } from '@openscout/contracts';
import { Button } from '@openscout/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@openscout/ui/components/dropdown-menu';
import { Input } from '@openscout/ui/components/input';
import { cn } from '@openscout/ui/lib/utils';
import { MoreHorizontal } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { useT, type TranslateFunction } from '../../i18n';

/** Optional research summary attached to a session by `agent.listSessions`. */
export interface SessionResearchSummary {
  status?: string;
  lastActivityAt?: string;
  researchId?: string;
}

export type SessionTone = 'running' | 'waiting' | 'done' | 'incomplete' | 'failed' | 'idle';

const TONE_LABEL_KEYS: Record<SessionTone, string> = {
  running: 'research.item.status.running',
  waiting: 'research.item.status.waiting',
  done: 'research.status.completed',
  incomplete: 'research.item.incomplete',
  failed: 'research.status.failed',
  idle: 'research.status.cancelled',
};

const TONE_DOT_CLASSES: Record<SessionTone, string> = {
  running: 'bg-emerald-500 motion-safe:animate-pulse',
  waiting: 'bg-amber-500',
  done: 'bg-emerald-500',
  incomplete: 'border border-emerald-500 bg-transparent',
  failed: 'bg-destructive',
  idle: 'bg-muted-foreground/40',
};

/**
 * Reads the optional research summary without requiring the contracts to spell
 * it out yet. Both a top-level `research` field (future contract) and
 * `metadata.research` (current persisted shape) are accepted.
 */
export function readSessionResearch(session: AgentSession): SessionResearchSummary | undefined {
  const direct = (session as { research?: unknown }).research;
  const metadata = session.metadata['research'];
  const candidate = direct ?? metadata;
  if (candidate === null || typeof candidate !== 'object') {
    return undefined;
  }
  const record = candidate as Record<string, unknown>;
  return {
    ...(typeof record.status === 'string' ? { status: record.status } : {}),
    ...(typeof record.lastActivityAt === 'string' ? { lastActivityAt: record.lastActivityAt } : {}),
    ...(typeof record.researchId === 'string' ? { researchId: record.researchId } : {}),
  };
}

/** Maps the persisted session state (plus research run state) to one dot tone. */
export function sessionTone(
  status: AgentSessionStatus,
  research: SessionResearchSummary | undefined,
): SessionTone {
  switch (status) {
    case 'active':
      return 'running';
    case 'completed':
      return research?.status === 'abandoned' ? 'incomplete' : 'done';
    case 'failed':
      return 'failed';
    case 'cancelled':
      return 'idle';
  }
}

/** Relative "2 min ago" copy; undefined for an unparseable timestamp. */
export function relativeTimeLabel(
  createdAt: string,
  t: TranslateFunction,
  now: number = Date.now(),
): string | undefined {
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) {
    return undefined;
  }
  const minutes = Math.floor(Math.max(0, now - created) / 60_000);
  if (minutes < 1) {
    return t('research.item.relative.justNow');
  }
  if (minutes < 60) {
    return t('research.item.relative.minutes', { count: minutes });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return t('research.item.relative.hours', { count: hours });
  }
  return t('research.item.relative.days', { count: Math.floor(hours / 24) });
}

export type SessionGroupKey = 'pinned' | 'today' | 'yesterday' | 'last7' | 'earlier';

export interface SessionGroup {
  key: SessionGroupKey;
  labelKey: string;
  sessions: AgentSession[];
}

const GROUP_LABEL_KEYS: Record<SessionGroupKey, string> = {
  pinned: 'research.rail.groups.pinned',
  today: 'research.rail.groups.today',
  yesterday: 'research.rail.groups.yesterday',
  last7: 'research.rail.groups.last7',
  earlier: 'research.rail.groups.earlier',
};

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * Groups sessions into the rail's pinned + date buckets. Pinned sessions only
 * appear in the pinned group so the list never duplicates an entry.
 */
export function groupSessions(
  sessions: readonly AgentSession[],
  pinnedIds: ReadonlySet<string>,
  now: Date = new Date(),
): SessionGroup[] {
  const buckets: Record<Exclude<SessionGroupKey, 'pinned'>, AgentSession[]> = {
    today: [],
    yesterday: [],
    last7: [],
    earlier: [],
  };
  const pinned: AgentSession[] = [];
  const today = startOfDay(now);

  for (const session of sessions) {
    if (pinnedIds.has(session.id)) {
      pinned.push(session);
      continue;
    }
    const created = Date.parse(session.createdAt);
    if (!Number.isFinite(created)) {
      buckets.earlier.push(session);
      continue;
    }
    const dayDiff = Math.round((today - startOfDay(new Date(created))) / 86_400_000);
    if (dayDiff <= 0) {
      buckets.today.push(session);
    } else if (dayDiff === 1) {
      buckets.yesterday.push(session);
    } else if (dayDiff <= 7) {
      buckets.last7.push(session);
    } else {
      buckets.earlier.push(session);
    }
  }

  const ordered: SessionGroupKey[] = ['pinned', 'today', 'yesterday', 'last7', 'earlier'];
  const byKey: Record<SessionGroupKey, AgentSession[]> = { pinned, ...buckets };
  return ordered
    .filter((key) => byKey[key].length > 0)
    .map((key) => ({ key, labelKey: GROUP_LABEL_KEYS[key], sessions: byKey[key] }));
}

export interface SessionItemProps {
  session: AgentSession;
  name: string;
  selected: boolean;
  pinned: boolean;
  onSelect: () => void;
  onTogglePin: () => void;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<boolean>;
  onExport: () => Promise<void>;
}

/**
 * One rail entry: status dot, single-line title, relative-time/status line and
 * the hover menu (rename, pin, export, delete with confirmation).
 */
export function SessionItem({
  session,
  name,
  selected,
  pinned,
  onSelect,
  onTogglePin,
  onRename,
  onDelete,
  onExport,
}: SessionItemProps) {
  const t = useT();
  const [mode, setMode] = useState<'idle' | 'renaming' | 'confirmingDelete'>('idle');
  const [draftName, setDraftName] = useState(name);
  const [pending, setPending] = useState<'rename' | 'delete' | 'export' | null>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);

  const tone = sessionTone(session.status, readSessionResearch(session));
  const relative = relativeTimeLabel(session.createdAt, t);

  const beginRename = (): void => {
    setDraftName(name);
    setMode('renaming');
    setError(undefined);
    setNotice(undefined);
  };

  const submitRename = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const nextName = draftName.trim();
    if (nextName === '') {
      return;
    }
    setPending('rename');
    setError(undefined);
    void (async () => {
      try {
        await onRename(nextName);
        setMode('idle');
      } catch {
        setError(t('research.item.actionError'));
      } finally {
        setPending(null);
      }
    })();
  };

  const confirmDelete = (): void => {
    setPending('delete');
    setError(undefined);
    void (async () => {
      try {
        const deleted = await onDelete();
        setMode('idle');
        if (!deleted) {
          setNotice(t('research.item.delete.alreadyDeleted'));
        }
      } catch {
        setError(t('research.item.actionError'));
      } finally {
        setPending(null);
      }
    })();
  };

  const exportSession = (): void => {
    setPending('export');
    setError(undefined);
    setNotice(undefined);
    void (async () => {
      try {
        await onExport();
      } catch {
        setError(t('research.item.actionError'));
      } finally {
        setPending(null);
      }
    })();
  };

  return (
    <div
      className={cn(
        'group/session flex flex-col gap-2 border-l-2 px-2 py-2 transition-colors',
        selected ? 'border-primary bg-muted/50' : 'border-transparent hover:bg-muted/30',
      )}
      data-session-id={session.id}
      data-selected={selected ? 'true' : undefined}
    >
      <div className="flex items-start gap-1">
        <button
          type="button"
          aria-pressed={selected}
          onClick={onSelect}
          className="flex min-w-0 flex-1 items-start gap-2 rounded-md px-1 py-1 text-left focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <span
            aria-hidden="true"
            data-tone={tone}
            className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', TONE_DOT_CLASSES[tone])}
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="min-w-0 truncate text-sm font-medium text-foreground">{name}</span>
            <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
              <span className="truncate">{t(TONE_LABEL_KEYS[tone])}</span>
              {relative === undefined ? null : (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">{relative}</span>
                </>
              )}
            </span>
          </span>
        </button>

        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('research.item.more.aria', { name })}
                disabled={pending !== null}
              >
                <MoreHorizontal aria-hidden="true" />
              </Button>
            }
          />
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={beginRename}>{t('research.item.rename')}</DropdownMenuItem>
            <DropdownMenuItem onClick={onTogglePin}>
              {t(pinned ? 'research.item.unpin' : 'research.item.pin')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={exportSession}>{t('research.item.export')}</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => {
                setMode('confirmingDelete');
                setError(undefined);
                setNotice(undefined);
              }}
            >
              {t('research.action.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {mode === 'renaming' ? (
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(event) => {
            submitRename(event);
          }}
        >
          <Input
            aria-label={t('research.item.rename.inputLabel')}
            value={draftName}
            disabled={pending === 'rename'}
            onChange={(event) => {
              setDraftName(event.target.value);
            }}
          />
          <div className="flex justify-end gap-1">
            <Button
              type="submit"
              size="xs"
              disabled={pending === 'rename' || draftName.trim() === ''}
            >
              {pending === 'rename' ? t('research.action.saving') : t('research.action.save')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setMode('idle');
              }}
            >
              {t('research.action.cancel')}
            </Button>
          </div>
        </form>
      ) : null}

      {mode === 'confirmingDelete' ? (
        <div
          role="alertdialog"
          aria-label={t('research.item.delete.confirmTitle')}
          className="flex flex-col gap-2 rounded-md border border-destructive/40 p-2"
        >
          <p className="text-xs text-destructive">
            {t(
              session.status === 'active'
                ? 'research.item.delete.confirmActiveDescription'
                : 'research.item.delete.confirmDescription',
              { name },
            )}
          </p>
          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              size="xs"
              variant="destructive"
              disabled={pending === 'delete'}
              onClick={confirmDelete}
            >
              {pending === 'delete'
                ? t('research.action.deleting')
                : t('research.action.confirmDelete')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setMode('idle');
              }}
            >
              {t('research.action.cancel')}
            </Button>
          </div>
        </div>
      ) : null}

      {error === undefined ? null : (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {notice === undefined ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}
    </div>
  );
}
