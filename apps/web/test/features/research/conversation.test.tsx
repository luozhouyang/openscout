import type { AgentSession, AiProvider } from '@openscout/contracts';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { invokeIpcMock, useIpcQueryMock, sendMock, stopMock, composerState } = vi.hoisted(() => ({
  invokeIpcMock: vi.fn(),
  useIpcQueryMock: vi.fn(),
  sendMock: vi.fn(async () => true),
  stopMock: vi.fn(),
  composerState: {
    approvalPending: false,
    noProvider: false,
  },
}));

vi.mock('../../../src/hooks/use-api-query', () => ({
  useApiQuery: (...args: unknown[]) => useIpcQueryMock(...args),
}));

vi.mock('../../../src/lib/ipc', () => ({
  invokeIpc: (...args: unknown[]) => invokeIpcMock(...args),
  subscribeIpcEvent: () => () => {},
}));
vi.mock('../../../src/lib/api-client', async () => {
  const ipc = await import('../../../src/lib/ipc');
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

interface MockComposerApi {
  status: 'ready' | 'submitted' | 'streaming' | 'error';
  busy: boolean;
  approvalPending: boolean;
  noProvider: boolean;
  send: (text: string) => Promise<boolean>;
  stop: () => void;
}

vi.mock('../../../src/features/agent/agent-chat', () => ({
  AgentChat: ({
    sessionId,
    renderComposer,
  }: {
    sessionId: string;
    renderComposer?: ((api: MockComposerApi) => ReactNode) | undefined;
  }) => (
    <div data-testid="agent-chat" data-session-id={sessionId}>
      {renderComposer?.({
        status: 'ready',
        busy: false,
        approvalPending: composerState.approvalPending,
        noProvider: composerState.noProvider,
        send: sendMock,
        stop: stopMock,
      })}
    </div>
  ),
}));

import { I18nProvider } from '../../../src/i18n';
import { Conversation } from '../../../src/features/research/conversation';

const SESSION: AgentSession = {
  id: 's1',
  goal: 'Wall art niches',
  status: 'active',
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

function renderEn(ui: ReactNode) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

beforeEach(() => {
  window.localStorage.clear();
  window.location.hash = '';
  invokeIpcMock.mockReset();
  sendMock.mockClear();
  stopMock.mockClear();
  composerState.approvalPending = false;
  composerState.noProvider = false;
  useIpcQueryMock.mockImplementation((channel: string) => {
    const fallback = { data: undefined, isLoading: false, error: null, refetch: vi.fn() };
    if (channel === 'agent.getSession') {
      return { ...fallback, data: { session: SESSION, messages: [] } };
    }
    return fallback;
  });
});

describe('Conversation', () => {
  it('renders the AI Elements composer for a selected session', async () => {
    const user = userEvent.setup();
    renderEn(
      <Conversation sessionId="s1" session={SESSION} providers={[PROVIDER]} onStart={vi.fn()} />,
    );

    expect(screen.getByTestId('agent-chat')).toHaveAttribute('data-session-id', 's1');

    // The empty-state composer is not shown; the session uses the same
    // AI Elements composer through AgentChat's renderComposer.
    const composer = screen.getByRole('textbox', { name: 'Research question or goal' });
    expect(composer).toBeInTheDocument();

    await user.type(composer, 'Find more niches');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(sendMock).toHaveBeenCalledWith('Find more niches');
  });

  it('does not fetch a session that is still being created', () => {
    renderEn(
      <Conversation
        sessionId="pending-1"
        initialPrompt="Find wall art"
        isPending
        onStart={vi.fn()}
      />,
    );

    const getSessionCalls = useIpcQueryMock.mock.calls.filter(
      ([channel]) => channel === 'agent.getSession',
    );
    expect(getSessionCalls).toHaveLength(1);
    expect(getSessionCalls[0]?.[2]).toMatchObject({ enabled: false });
  });

  it('cancels the active run from the header stop button and refreshes run state', async () => {
    const user = userEvent.setup();
    const onSettled = vi.fn();
    invokeIpcMock.mockImplementation(async (channel: string) => {
      if (channel === 'agent.chat.reconnect') {
        return { runId: 'run-1', chunks: [] };
      }
      if (channel === 'agent.chat.cancel') {
        return { cancelled: true };
      }
      return undefined;
    });

    renderEn(
      <Conversation
        sessionId="s1"
        session={SESSION}
        providers={[PROVIDER]}
        onStart={vi.fn()}
        onSettled={onSettled}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Stop' }));

    await waitFor(() => {
      expect(invokeIpcMock).toHaveBeenCalledWith('agent.chat.cancel', {
        sessionId: 's1',
        runId: 'run-1',
      });
      expect(onSettled).toHaveBeenCalled();
    });
  });

  it('asks the host to refresh when a listed session row has disappeared', async () => {
    const onSettled = vi.fn();
    useIpcQueryMock.mockImplementation((channel: string) => {
      const fallback = {
        data: undefined,
        isLoading: false,
        error: null,
        isSuccess: channel !== 'agent.getSession',
        refetch: vi.fn(),
      };
      if (channel === 'agent.getSession') {
        return { ...fallback, isSuccess: true };
      }
      return fallback;
    });

    renderEn(
      <Conversation
        sessionId="s1"
        session={SESSION}
        providers={[PROVIDER]}
        onStart={vi.fn()}
        onSettled={onSettled}
      />,
    );

    await waitFor(() => {
      expect(onSettled).toHaveBeenCalled();
    });
  });

  it('does not fetch a session row the rail has not confirmed', () => {
    renderEn(<Conversation sessionId="unknown-1" onStart={vi.fn()} />);

    const getSessionCalls = useIpcQueryMock.mock.calls.filter(
      ([channel]) => channel === 'agent.getSession',
    );
    expect(getSessionCalls).toHaveLength(1);
    expect(getSessionCalls[0]?.[2]).toMatchObject({ enabled: false });
  });

  it('disables sending and explains an approval wait in a selected session', () => {
    composerState.approvalPending = true;
    renderEn(
      <Conversation sessionId="s1" session={SESSION} providers={[PROVIDER]} onStart={vi.fn()} />,
    );

    expect(screen.getByRole('textbox', { name: 'Research question or goal' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(
      screen.getByText('Approve or deny the tool call above to continue.'),
    ).toBeInTheDocument();
  });
});
