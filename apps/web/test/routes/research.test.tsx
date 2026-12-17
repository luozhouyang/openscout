import type { AgentSession, AiProvider } from '@openscout/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeIpcMock, useIpcQueryMock } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
}));

vi.mock('../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: () => () => {},
}));
vi.mock('../../src/lib/api-client', async () => {
  const ipc = await import('../../src/lib/ipc');
  const invoke = (ipc as { invokeIpc?: (channel: string, ...args: unknown[]) => unknown })
    .invokeIpc;
  const createProxy = (path: string[] = []): unknown =>
    new Proxy(() => undefined, {
      get(_target, property) {
        if (typeof property !== 'string' || property === 'then') return undefined;
        return createProxy([...path, property]);
      },
      apply(_target, _thisArg, args: unknown[]) {
        return invoke?.(path.join('.'), ...args);
      },
    });
  return { apiClient: createProxy() };
});

vi.mock('../../src/features/agent/agent-chat', () => ({
  AgentChat: ({
    sessionId,
    initialPrompt,
  }: {
    sessionId: string;
    initialPrompt?: string | undefined;
  }) => (
    <div data-testid="agent-chat" data-session-id={sessionId}>
      {initialPrompt ?? ''}
    </div>
  ),
}));

import { readHashPath, resolveRoute } from '../../src/app/router';
import { groupSessions, sessionTone } from '../../src/features/research/session-item';
import { runStatusKey } from '../../src/features/research/run-header';
import { I18nProvider } from '../../src/i18n';
import { NotFoundPage } from '../../src/routes/not-found';
import { readResearchSessionId, ResearchPage } from '../../src/routes/research';

const SESSION: AgentSession = {
  id: 's1',
  goal: 'Wall art niches',
  status: 'completed',
  createdAt: '2026-12-10T00:00:00.000Z',
  metadata: {},
};

const PROVIDER: AiProvider = {
  id: 'p1',
  name: 'OpenAI',
  kind: 'openai',
  model: 'gpt-5',
  enabled: true,
  hasApiKey: true,
};

interface QueryResult {
  data?: unknown;
  isLoading?: boolean;
  error?: Error | null;
}

interface MockQueriesOptions {
  sessions?: AgentSession[];
  providers?: AiProvider[];
  detail?: QueryResult;
}

function refetchMock(): ReturnType<typeof vi.fn> {
  return vi.fn().mockResolvedValue(undefined);
}

function mockQueries({
  sessions = [SESSION],
  providers = [PROVIDER],
  detail = {
    data: { session: SESSION, messages: [] },
    isLoading: false,
    error: null,
  },
}: MockQueriesOptions = {}): void {
  useIpcQueryMock.mockImplementation((channel: string, input?: { sessionId?: string }) => {
    const fallback = { data: undefined, isLoading: false, error: null, refetch: refetchMock() };
    if (channel === 'agent.listSessions') {
      return { ...fallback, data: sessions, refetch: refetchMock() };
    }
    if (channel === 'ai.listProviders') {
      return { ...fallback, data: providers };
    }
    if (channel === 'agent.getSession') {
      return input?.sessionId === SESSION.id ? { ...fallback, ...detail } : fallback;
    }
    return fallback;
  });
}

beforeEach(() => {
  window.location.hash = '';
  window.localStorage.clear();
  invokeIpcMock.mockReset();
  useIpcQueryMock.mockReset();
  mockQueries();
});

describe('ResearchPage', () => {
  it('shows the rail, the empty state and the composer', () => {
    render(<ResearchPage />);
    expect(screen.getByText('Wall art niches')).toBeInTheDocument();
    expect(screen.getByText('从一个研究问题开始')).toBeInTheDocument();
    expect(screen.getByPlaceholderText(/研究问题|研究目标/)).toBeInTheDocument();
  });

  it('reads the selected session only from the session query parameter', () => {
    expect(readResearchSessionId('#/research?session=s1')).toBe('s1');
    expect(readResearchSessionId('#/research?foo=1&session=s%202')).toBe('s 2');
    expect(readResearchSessionId('#/research')).toBeUndefined();
    expect(readResearchSessionId('#/research?session=')).toBeUndefined();
    expect(readHashPath('#/research?session=s1')).toBe('/research');
  });

  it('keeps every research path on the shell and redirects the old routes', () => {
    expect(resolveRoute('/research')).toBe(ResearchPage);
    for (const path of ['/research/new', '/research/running', '/research/history']) {
      expect(resolveRoute(path), path).not.toBe(NotFoundPage);
    }
  });

  it('fills the composer from a starter prompt without sending', async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);

    const prompt = screen.getByRole('button', { name: /Etsy 宠物纪念品/ });
    await user.click(prompt);

    expect(screen.getByPlaceholderText(/研究问题|研究目标/)).toHaveValue(prompt.textContent);
    expect(screen.queryByTestId('agent-chat')).not.toBeInTheDocument();
  });

  it('inserts a newline for Shift+Enter instead of sending', async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);

    const composer = screen.getByPlaceholderText(/研究问题|研究目标/);
    await user.type(composer, '第一行');
    await user.keyboard('{Shift>}{Enter}{/Shift}');
    await user.type(composer, '第二行');

    expect(composer).toHaveValue('第一行\n第二行');
    expect(screen.queryByTestId('agent-chat')).not.toBeInTheDocument();
  });

  it('drops a deep link whose session no longer exists', async () => {
    window.location.hash = '#/research?session=deleted-session';
    render(<ResearchPage />);

    const getSession = useIpcQueryMock.mock.calls.find(
      ([channel, input]) =>
        channel === 'agent.getSession' &&
        (input as { sessionId?: string } | undefined)?.sessionId === 'deleted-session',
    );
    expect((getSession?.[2] as { enabled?: boolean } | undefined)?.enabled).toBe(false);
    await waitFor(() => {
      expect(window.location.hash).toBe('#/research');
    });
  });

  it('starts a session from Enter and hands the prompt to its transport', async () => {
    const user = userEvent.setup();
    render(<ResearchPage />);

    await user.type(
      screen.getByPlaceholderText(/研究问题|研究目标/),
      'Find wall art niches{Enter}',
    );

    const chat = await screen.findByTestId('agent-chat');
    expect(chat).toHaveTextContent('Find wall art niches');
    expect(window.location.hash).toContain('session=');
  });

  it('creates one session when Enter is pressed twice in the same tick', async () => {
    const randomUUID = vi.spyOn(crypto, 'randomUUID');
    render(<ResearchPage />);

    const composer = screen.getByPlaceholderText(/研究问题|研究目标/);
    fireEvent.change(composer, { target: { value: 'Double send' } });
    await act(async () => {
      fireEvent.keyDown(composer, { key: 'Enter' });
      fireEvent.keyDown(composer, { key: 'Enter' });
    });

    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toContain('session=');
    randomUUID.mockRestore();
  });

  it('keeps the optimistic session until the list confirms it', async () => {
    mockQueries({ sessions: [] });
    render(<ResearchPage />);

    await userEvent.type(screen.getByPlaceholderText(/研究问题|研究目标/), 'New session{Enter}');

    const rail = screen.getByRole('complementary', { name: '研究会话' });
    expect(within(rail).getByText('New session')).toBeInTheDocument();
  });

  it('explains why sending is disabled when no model is configured', () => {
    mockQueries({ providers: [] });
    render(<ResearchPage />);

    expect(screen.getByText('未配置模型，暂时无法发送。')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '去配置模型' })).toHaveAttribute(
      'href',
      '#/settings/ai-providers',
    );
  });

  it('resumes the session deep link through the shared chat transport', async () => {
    window.location.hash = '#/research?session=s1';
    render(<ResearchPage />);

    expect(await screen.findByTestId('agent-chat')).toHaveAttribute('data-session-id', 's1');
    expect(screen.getAllByText('Wall art niches').length).toBeGreaterThan(0);
  });

  it('renders English copy when requested', () => {
    render(
      <I18nProvider initialLocale="en">
        <ResearchPage />
      </I18nProvider>,
    );

    expect(screen.getByText('Start with a research question')).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText('Describe your research question or goal…'),
    ).toBeInTheDocument();
  });
});

describe('session rail grouping and status', () => {
  function session(id: string, createdAt: Date, status: AgentSession['status'] = 'completed') {
    return {
      id,
      goal: id,
      status,
      createdAt: createdAt.toISOString(),
      metadata: {},
    } satisfies AgentSession;
  }

  it('groups pinned, today, yesterday, last 7 and earlier without duplicates', () => {
    const now = new Date(2026, 11, 10, 12, 0, 0);
    const groups = groupSessions(
      [
        session('pinned', new Date(2026, 11, 10, 9, 0, 0)),
        session('today', new Date(2026, 11, 10, 8, 0, 0)),
        session('yesterday', new Date(2026, 11, 9, 8, 0, 0)),
        session('last7', new Date(2026, 11, 5, 8, 0, 0)),
        session('earlier', new Date(2026, 10, 1, 8, 0, 0)),
      ],
      new Set(['pinned']),
      now,
    );

    expect(groups.map((group) => group.key)).toEqual([
      'pinned',
      'today',
      'yesterday',
      'last7',
      'earlier',
    ]);
    expect(groups[0]?.sessions.map((item) => item.id)).toEqual(['pinned']);
    expect(groups[1]?.sessions.map((item) => item.id)).toEqual(['today']);
  });

  it('maps session and research state onto a status tone', () => {
    expect(sessionTone('active', { status: 'open' })).toBe('running');
    expect(sessionTone('active', undefined)).toBe('running');
    expect(sessionTone('completed', { status: 'finalized' })).toBe('done');
    expect(sessionTone('completed', { status: 'abandoned' })).toBe('incomplete');
    expect(sessionTone('failed', undefined)).toBe('failed');
  });

  it('names the run header state from the persisted run', () => {
    expect(runStatusKey(undefined, undefined)).toBe('research.header.status.idle');
    expect(runStatusKey('active', 'open')).toBe('research.header.status.collecting');
    expect(runStatusKey('completed', 'finalized')).toBe('research.header.status.published');
    expect(runStatusKey('completed', 'abandoned')).toBe('research.header.status.incomplete');
    expect(runStatusKey('cancelled', undefined)).toBe('research.header.status.stopped');
  });
});
