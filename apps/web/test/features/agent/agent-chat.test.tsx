import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatTransport, UIMessageChunk } from 'ai';
import { isToolUIPart } from 'ai';
import type { ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../../../src/i18n';
import { AgentChat } from '../../../src/features/agent/agent-chat';
import { EvidenceCitations } from '../../../src/features/agent/evidence-citations';
import { MessageParts } from '../../../src/features/agent/message-parts';
import { PlanTimeline } from '../../../src/features/agent/plan-timeline';
import { ToolStep } from '../../../src/features/agent/tool-step';
import type { AgentDataParts, AgentUIMessage } from '../../../src/features/agent/types';

/** Render with English copy for assertions on translated labels. */
function renderEn(ui: ReactElement) {
  return render(<I18nProvider initialLocale="en">{ui}</I18nProvider>);
}

function closedStream(): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start: (controller) => {
      controller.close();
    },
  });
}

/** A replay stream shaped like `agent.chat.reconnect` for an in-flight run. */
function replayStream(text: string): ReadableStream<UIMessageChunk> {
  return new ReadableStream<UIMessageChunk>({
    start: (controller) => {
      controller.enqueue({ type: 'start', messageId: 'replayed-assistant' });
      controller.enqueue({ type: 'text-start', id: 'replayed-text' });
      controller.enqueue({ type: 'text-delta', id: 'replayed-text', delta: text });
      controller.enqueue({ type: 'text-end', id: 'replayed-text' });
      controller.enqueue({ type: 'finish' });
      controller.close();
    },
  });
}

function emptyTransport(): ChatTransport<AgentUIMessage> {
  return {
    sendMessages: async () => closedStream(),
    reconnectToStream: async () => null,
  };
}

/** A conversation paused on a mutating tool call, as history replays it. */
function approvalMessages(): AgentUIMessage[] {
  return [
    {
      id: 'approval-user',
      role: 'user',
      parts: [{ type: 'text', text: 'Research wall art.' }],
    },
    {
      id: 'approval-assistant',
      role: 'assistant',
      parts: [
        {
          type: 'tool-open_listing',
          toolCallId: 'call-approval',
          state: 'approval-requested',
          input: { listingId: '123' },
          approval: { id: 'a1' },
        },
      ],
    },
  ];
}

/**
 * A transport that answers an approval with the tool's output and a short
 * assistant text message, the way a resumed run replays its tool result.
 */
function resumedTransport(toolCallId: string, output: unknown, text: string) {
  const sendMessages = vi.fn(
    async (
      _options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0],
    ): Promise<ReadableStream<UIMessageChunk>> =>
      new ReadableStream<UIMessageChunk>({
        start(controller) {
          controller.enqueue({ type: 'start' });
          controller.enqueue({ type: 'tool-output-available', toolCallId, output });
          controller.enqueue({ type: 'text-start', id: 'reply' });
          controller.enqueue({ type: 'text-delta', id: 'reply', delta: text });
          controller.enqueue({ type: 'text-end', id: 'reply' });
          controller.enqueue({ type: 'finish' });
          controller.close();
        },
      }),
  );
  const transport: ChatTransport<AgentUIMessage> = {
    sendMessages,
    reconnectToStream: async () => null,
  };
  return { transport, sendMessages };
}

/** A transport whose response never closes, for exercising stop/streaming. */
function openTransport() {
  const signals: AbortSignal[] = [];
  const sendMessages = vi.fn(
    async (
      options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0],
    ): Promise<ReadableStream<UIMessageChunk>> => {
      if (options.abortSignal !== undefined) {
        signals.push(options.abortSignal);
      }
      return new ReadableStream<UIMessageChunk>({
        start: (controller) => {
          controller.enqueue({ type: 'text-start', id: 'stream-1' });
          controller.enqueue({ type: 'text-delta', id: 'stream-1', delta: 'Working…' });
        },
      });
    },
  );
  const transport: ChatTransport<AgentUIMessage> = {
    sendMessages,
    reconnectToStream: async () => null,
  };
  return { transport, sendMessages, signals };
}

/**
 * A transport that pauses on a tool approval: it streams the tool call and the
 * approval request, then keeps the stream open exactly as a waiting run does.
 */
function approvalWaitTransport() {
  const sendMessages = vi.fn(
    async (
      _options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0],
    ): Promise<ReadableStream<UIMessageChunk>> =>
      new ReadableStream<UIMessageChunk>({
        start: (controller) => {
          controller.enqueue({ type: 'start', messageId: 'approval-wait-assistant' });
          controller.enqueue({
            type: 'tool-input-available',
            toolCallId: 'call-live',
            toolName: 'open_listing',
            input: { listingId: '123' },
          });
          controller.enqueue({
            type: 'tool-approval-request',
            approvalId: 'approval-live',
            toolCallId: 'call-live',
            reason: 'Opens an external page',
          });
          // Never closes: the run is waiting on the user's decision.
        },
      }),
  );
  const transport: ChatTransport<AgentUIMessage> = {
    sendMessages,
    reconnectToStream: async () => null,
  };
  return { transport, sendMessages };
}

describe('MessageParts', () => {
  it('renders text, a grouped tool call and plan data', async () => {
    const user = userEvent.setup();
    renderEn(
      <MessageParts
        message={{
          id: 'm1',
          role: 'assistant',
          parts: [
            { type: 'text', text: 'Here is the plan.' },
            {
              type: 'tool-search_marketplace_products',
              toolCallId: 'c1',
              state: 'output-available',
              input: { query: 'wall art' },
              output: { items: 3 },
            },
            {
              type: 'data-plan',
              id: 'p1',
              data: {
                planId: 'plan-1',
                steps: [{ id: 's1', name: 'Search Etsy', tool: 'search_marketplace_products' }],
              },
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('Here is the plan.')).toBeInTheDocument();
    expect(screen.getByText('Search Etsy')).toBeInTheDocument();

    // Reasoning and tool parts collapse into one "thinking" summary.
    await user.click(screen.getByRole('button', { name: /Researched · 1 steps/ }));

    const step = screen.getByRole('button', { name: /Search/ });
    expect(step).toBeInTheDocument();

    await user.click(step);
    expect(screen.getByText('Output')).toBeInTheDocument();
    expect(screen.getByText(/"items": 3/)).toBeInTheDocument();
  });

  it('renders reasoning, evidence and only links http(s) sources', async () => {
    const user = userEvent.setup();
    renderEn(
      <MessageParts
        message={{
          id: 'm2',
          role: 'assistant',
          parts: [
            { type: 'reasoning', id: 'r1', text: 'Checking demand first.' },
            {
              type: 'data-evidence',
              id: 'e1',
              data: { ids: ['ev-1', 'ev-2'], summary: 'Two listings corroborate demand.' },
            },
            {
              type: 'source-url',
              sourceId: 'src-1',
              url: 'https://example.com/listing',
              title: 'Example listing',
            },
            {
              type: 'source-url',
              sourceId: 'src-2',
              url: 'javascript:alert(1)',
              title: 'Unsafe listing',
            },
            { type: 'step-start' },
          ],
        }}
      />,
    );

    // A settled reasoning group starts collapsed; open it to read the text.
    await user.click(screen.getByRole('button', { name: /Researched · 1 steps/ }));
    expect(screen.getAllByText('Checking demand first.')[0]).toBeVisible();

    expect(screen.getByText('Two listings corroborate demand.')).toBeInTheDocument();
    const evidenceButton = screen.getByRole('button', { name: 'Evidence ids' });
    expect(evidenceButton).toHaveTextContent('Evidence');
    expect(screen.getAllByRole('button', { name: 'Evidence ids' })).toHaveLength(1);
    expect(screen.queryByText('ev-1')).not.toBeInTheDocument();
    expect(screen.queryByText('ev-2')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Example listing' })).toHaveAttribute(
      'href',
      'https://example.com/listing',
    );
    expect(screen.queryByRole('link', { name: 'Unsafe listing' })).not.toBeInTheDocument();
    expect(screen.getByText('Unsafe listing')).toBeInTheDocument();
  });

  it('survives malformed plan and evidence data', () => {
    renderEn(
      <MessageParts
        message={{
          id: 'm3',
          role: 'assistant',
          parts: [
            {
              type: 'data-plan',
              id: 'p-bad',
              data: { steps: undefined } as unknown as AgentDataParts['plan'],
            },
            {
              type: 'data-evidence',
              id: 'e-bad',
              data: { ids: undefined } as unknown as AgentDataParts['evidence'],
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('The agent has not outlined its steps yet.')).toBeInTheDocument();
    expect(screen.getByText('No evidence collected yet.')).toBeInTheDocument();
  });
});

describe('ToolStep', () => {
  it('reveals output-available results behind the disclosure', async () => {
    const user = userEvent.setup();
    renderEn(
      <ToolStep
        part={{
          type: 'tool-search_marketplace_products',
          toolCallId: 'c1',
          state: 'output-available',
          input: { query: 'wall art' },
          output: { items: 3 },
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Search/ }));

    expect(screen.getByText('Input')).toBeInTheDocument();
    expect(screen.getByText('Output')).toBeInTheDocument();
    expect(screen.getByText(/"items": 3/)).toBeInTheDocument();
  });

  it('renders the error text for output-error parts', async () => {
    const user = userEvent.setup();
    renderEn(
      <ToolStep
        part={{
          type: 'tool-search_marketplace_products',
          toolCallId: 'c2',
          state: 'output-error',
          input: { query: 'wall art' },
          errorText: 'Connector unavailable',
        }}
      />,
    );

    expect(screen.getByText('Error')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Search/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Connector unavailable');
  });

  it('omits an absent input for output-error parts', async () => {
    const user = userEvent.setup();
    renderEn(
      <ToolStep
        part={{
          type: 'tool-search_marketplace_products',
          toolCallId: 'c2b',
          state: 'output-error',
          input: undefined,
          errorText: 'Failed before the input was parsed',
        }}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Search/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed before the input was parsed');
    expect(screen.queryByText('Input')).not.toBeInTheDocument();
    expect(screen.queryByText('…')).not.toBeInTheDocument();
  });

  it('shows the streaming state for input-streaming parts', () => {
    renderEn(
      <ToolStep
        part={{
          type: 'tool-search_marketplace_products',
          toolCallId: 'c2c',
          state: 'input-streaming',
          rawInput: '{"query":"wa',
        }}
      />,
    );

    expect(screen.getByText('Streaming input')).toBeInTheDocument();
    expect(screen.getByText('Search')).toBeInTheDocument();
  });

  it('announces approval-requested tool calls without approval actions', () => {
    renderEn(
      <ToolStep
        part={{
          type: 'tool-open_listing',
          toolCallId: 'c3',
          state: 'approval-requested',
          input: { listingId: '123' },
          approval: { id: 'approval-1', requestReason: 'Opens an external page' },
        }}
      />,
    );

    expect(screen.getByText('Approval requested')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
  });

  it('calls onApprovalResponse with the approval id when approved', async () => {
    const user = userEvent.setup();
    const onApprovalResponse = vi.fn();

    renderEn(
      <ToolStep
        part={{
          type: 'tool-open_listing',
          toolCallId: 'c7',
          state: 'approval-requested',
          input: { listingId: '123' },
          approval: { id: 'approval-7', requestReason: 'Opens an external page' },
        }}
        onApprovalResponse={onApprovalResponse}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Approve' }));

    expect(onApprovalResponse).toHaveBeenCalledWith({ id: 'approval-7', approved: true });
  });

  it('calls onApprovalResponse with the approval id when denied', async () => {
    const user = userEvent.setup();
    const onApprovalResponse = vi.fn();

    renderEn(
      <ToolStep
        part={{
          type: 'tool-open_listing',
          toolCallId: 'c8',
          state: 'approval-requested',
          input: { listingId: '456' },
          approval: { id: 'approval-8' },
        }}
        onApprovalResponse={onApprovalResponse}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Deny' }));
    await user.click(screen.getByRole('button', { name: 'Confirm deny' }));

    expect(onApprovalResponse).toHaveBeenCalledWith({ id: 'approval-8', approved: false });
  });

  it('keeps the approval buttons disabled until the handler settles', async () => {
    const user = userEvent.setup();
    let settle: () => void = () => {};
    const onApprovalResponse = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          settle = resolve;
        }),
    );

    renderEn(
      <ToolStep
        part={{
          type: 'tool-open_listing',
          toolCallId: 'c9',
          state: 'approval-requested',
          input: { listingId: '789' },
          approval: { id: 'approval-9' },
        }}
        onApprovalResponse={onApprovalResponse}
      />,
    );

    const approve = screen.getByRole('button', { name: 'Approve' });
    await user.click(approve);

    expect(approve).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled();
    expect(screen.getByText('Waiting for the agent…')).toBeInTheDocument();

    await act(async () => {
      settle();
    });

    await waitFor(() => {
      expect(approve).toBeEnabled();
    });
    expect(screen.queryByText('Waiting for the agent…')).not.toBeInTheDocument();
  });

  it('reports approval-responded outcomes', () => {
    renderEn(
      <>
        <ToolStep
          part={{
            type: 'tool-open_listing',
            toolCallId: 'c4',
            state: 'approval-responded',
            input: { listingId: '123' },
            approval: { id: 'approval-2', approved: true },
          }}
          onApprovalResponse={vi.fn()}
        />
        <ToolStep
          part={{
            type: 'tool-open_listing',
            toolCallId: 'c5',
            state: 'approval-responded',
            input: { listingId: '456' },
            approval: { id: 'approval-3', approved: false },
          }}
          onApprovalResponse={vi.fn()}
        />
      </>,
    );

    expect(screen.getByText('Approval granted.')).toBeInTheDocument();
    expect(screen.getByText('Approval denied.')).toBeInTheDocument();
  });

  it('reports output-denied parts', async () => {
    const user = userEvent.setup();
    renderEn(
      <ToolStep
        part={{
          type: 'tool-open_listing',
          toolCallId: 'c6',
          state: 'output-denied',
          input: { listingId: '789' },
          approval: { id: 'approval-4', approved: false },
        }}
        onApprovalResponse={vi.fn()}
      />,
    );

    expect(screen.getByText('Denied')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /open listing/ }));
    expect(screen.getByText('The tool call was denied.')).toBeInTheDocument();
  });
});

describe('PlanTimeline', () => {
  it('renders step names, tools and statuses', () => {
    renderEn(
      <PlanTimeline
        plan={{
          planId: 'plan-2',
          steps: [
            { id: 's1', name: 'Search Etsy', tool: 'search_marketplace_products' },
            {
              id: 's2',
              name: 'Score listings',
              tool: 'score_opportunities',
              status: 'completed',
            },
          ],
        }}
      />,
    );

    expect(screen.getByText('Search Etsy')).toBeInTheDocument();
    expect(screen.getByText('Score listings')).toBeInTheDocument();
    expect(screen.getByText('Pending')).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('shows a single empty-state message', () => {
    renderEn(<PlanTimeline plan={{ planId: 'plan-empty', steps: [] }} />);

    expect(screen.getByText('The agent has not outlined its steps yet.')).toBeInTheDocument();
    expect(screen.queryByText('No plan steps yet.')).not.toBeInTheDocument();
  });
});

describe('EvidenceCitations', () => {
  it('treats a malformed ids list as empty', () => {
    renderEn(
      <EvidenceCitations evidence={{ ids: undefined } as unknown as AgentDataParts['evidence']} />,
    );

    expect(screen.getByText('No evidence collected yet.')).toBeInTheDocument();
  });

  it('renders one evidence button for multiple cited ids', () => {
    renderEn(
      <EvidenceCitations
        evidence={{ ids: ['ev-1', 'ev-2', 'ev-3'], summary: 'Three listings corroborate demand.' }}
      />,
    );

    expect(screen.getByText('Three listings corroborate demand.')).toBeInTheDocument();
    const buttons = screen.getAllByRole('button', { name: 'Evidence ids' });
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveTextContent('Evidence');
    expect(screen.queryByText('ev-1')).not.toBeInTheDocument();
    expect(screen.queryByText('ev-2')).not.toBeInTheDocument();
  });
});

describe('AgentChat', () => {
  it('renders Chinese shell copy for the default locale', () => {
    render(
      <I18nProvider initialLocale="zh-CN">
        <AgentChat sessionId="session-zh" transport={emptyTransport()} resume={false} />
      </I18nProvider>,
    );

    expect(screen.getByRole('textbox', { name: '消息' })).toBeInTheDocument();
    expect(screen.getByPlaceholderText('描述要研究的产品机会…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
    expect(screen.getByText('智能体在本地运行，并在此流式显示进度。')).toBeInTheDocument();
    expect(screen.getByText('暂无消息。描述你想研究的机会，即可启动智能体。')).toBeInTheDocument();
  });

  it('resumes an in-flight run on mount and renders the replayed text', async () => {
    const reconnectToStream = vi.fn(async () => replayStream('Recovered conversation text.'));
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages: vi.fn(async () => closedStream()),
      reconnectToStream,
    };

    renderEn(<AgentChat sessionId="session-resume" transport={transport} />);

    expect(await screen.findByText('Recovered conversation text.')).toBeInTheDocument();
    expect(reconnectToStream).toHaveBeenCalledTimes(1);
  });

  it('does not resume when the resume prop is false', async () => {
    const reconnectToStream = vi.fn(async () => replayStream('Should not appear.'));
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages: vi.fn(async () => closedStream()),
      reconnectToStream,
    };

    renderEn(<AgentChat sessionId="session-no-resume" transport={transport} resume={false} />);

    await waitFor(() => {
      expect(reconnectToStream).not.toHaveBeenCalled();
    });
  });

  it('renders initial history messages without sending a request', () => {
    const initialMessages: AgentUIMessage[] = [
      {
        id: 'history-user',
        role: 'user',
        parts: [{ type: 'text', text: 'Research wall art on Etsy.' }],
      },
      {
        id: 'history-assistant',
        role: 'assistant',
        parts: [{ type: 'text', text: 'I will start with a marketplace search.' }],
      },
    ];

    renderEn(
      <AgentChat
        sessionId="session-1"
        initialMessages={initialMessages}
        transport={emptyTransport()}
      />,
    );

    expect(screen.getByText('Research wall art on Etsy.')).toBeInTheDocument();
    expect(screen.getByText('I will start with a marketplace search.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
  });

  it('applies history that arrives after mount', async () => {
    const transport = emptyTransport();
    const { rerender } = renderEn(<AgentChat sessionId="session-late" transport={transport} />);

    expect(screen.queryByText('Late history message.')).not.toBeInTheDocument();

    rerender(
      <AgentChat
        sessionId="session-late"
        transport={transport}
        initialMessages={[
          {
            id: 'late-user',
            role: 'user',
            parts: [{ type: 'text', text: 'Late history message.' }],
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Late history message.')).toBeInTheDocument();
    });
  });

  it('sends an initial prompt exactly once when the chat is idle and empty', async () => {
    const sendMessages = vi.fn(
      async (_options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0]) =>
        closedStream(),
    );
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages,
      reconnectToStream: async () => null,
    };

    const { rerender } = renderEn(
      <AgentChat
        sessionId="session-initial"
        transport={transport}
        initialPrompt="Research wall art on Etsy"
      />,
    );

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });

    const request = sendMessages.mock.calls[0]?.[0];
    expect(request?.messages.at(-1)?.role).toBe('user');
    expect(JSON.stringify(request?.messages.at(-1)?.parts)).toContain('Research wall art on Etsy');

    rerender(
      <AgentChat
        sessionId="session-initial"
        transport={transport}
        initialPrompt="Research wall art on Etsy"
      />,
    );

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });
  });

  it('does not send an initial prompt when history is already loaded', async () => {
    const sendMessages = vi.fn(
      async (_options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0]) =>
        closedStream(),
    );
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages,
      reconnectToStream: async () => null,
    };

    renderEn(
      <AgentChat
        sessionId="session-history"
        transport={transport}
        initialPrompt="Research wall art on Etsy"
        initialMessages={[
          {
            id: 'history-1',
            role: 'user',
            parts: [{ type: 'text', text: 'An earlier research goal.' }],
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('An earlier research goal.')).toBeInTheDocument();
    });
    expect(sendMessages).not.toHaveBeenCalled();
  });

  it('sends typed text and clears the composer on success', async () => {
    const user = userEvent.setup();
    const sendMessages = vi.fn(
      async (_options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0]) =>
        closedStream(),
    );
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages,
      reconnectToStream: async () => null,
    };

    renderEn(<AgentChat sessionId="session-send" transport={transport} />);

    const composer = screen.getByRole('textbox', { name: 'Message' });
    await user.type(composer, 'Research wall art');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });

    const request = sendMessages.mock.calls[0]?.[0];
    const lastMessage = request?.messages.at(-1);
    expect(lastMessage?.role).toBe('user');
    expect(JSON.stringify(lastMessage?.parts)).toContain('Research wall art');

    await waitFor(() => {
      expect(composer).toHaveValue('');
    });
  });

  it('blocks a second submit fired before the status changes', async () => {
    const { transport, sendMessages } = openTransport();

    renderEn(<AgentChat sessionId="session-double" transport={transport} />);

    const composer = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(composer, { target: { value: 'Research wall art' } });

    const form = composer.closest('form');
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    fireEvent.submit(form as HTMLFormElement);

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });
  });

  it('aborts the request when Stop is clicked', async () => {
    const user = userEvent.setup();
    const { transport, signals } = openTransport();
    const onSettled = vi.fn();

    renderEn(<AgentChat sessionId="session-stop" transport={transport} onSettled={onSettled} />);

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Research wall art');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // Streaming status is published once the first text chunk arrives.
    expect(await screen.findByText('Responding…')).toBeInTheDocument();

    const stop = await screen.findByRole('button', { name: 'Stop' });
    await user.click(stop);

    await waitFor(() => {
      expect(signals[0]?.aborted).toBe(true);
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
      expect(onSettled).toHaveBeenCalled();
    });
  });

  it('marks the message as stopped and keeps its parts', async () => {
    const user = userEvent.setup();

    function streamingTransport(): ChatTransport<AgentUIMessage> {
      return {
        sendMessages: async () =>
          new ReadableStream<UIMessageChunk>({
            start(controller) {
              controller.enqueue({ type: 'start', messageId: 'assistant-1' });
              controller.enqueue({ type: 'text-start', id: 't1' });
              controller.enqueue({ type: 'text-delta', id: 't1', delta: 'Partial finding' });
              // Never ends: the user must stop it.
            },
          }),
        reconnectToStream: async () => null,
      };
    }

    renderEn(<AgentChat sessionId="s1" transport={streamingTransport()} resume={false} />);

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Research mugs');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    expect(await screen.findByText('Partial finding')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Stop' }));

    expect(await screen.findByText('Generation stopped')).toBeInTheDocument();
    expect(screen.getByText('Partial finding')).toBeInTheDocument();
  });

  it('keeps the provider and reasoning when an approval resumes the run', async () => {
    const user = userEvent.setup();
    const { transport, sendMessages } = resumedTransport(
      'call-approval',
      { listingId: '123', opened: true },
      'Continuing after approval.',
    );

    renderEn(
      <AgentChat
        sessionId="s1"
        initialMessages={approvalMessages()}
        transport={transport}
        resume={false}
        providers={[
          {
            id: 'p1',
            name: 'OpenAI',
            kind: 'openai',
            model: 'gpt-5',
            enabled: true,
            hasApiKey: true,
          },
        ]}
      />,
    );

    await user.click(await screen.findByRole('button', { name: 'Approve' }));

    // The resumed run replays its tool result and text, so the automatic
    // approval request settles after exactly one send.
    expect(await screen.findByText('Continuing after approval.')).toBeInTheDocument();
    expect(sendMessages).toHaveBeenCalledTimes(1);

    const body = sendMessages.mock.calls[0]?.[0]?.body as Record<string, unknown> | undefined;
    expect(body).toMatchObject({ providerId: 'p1', reasoning: 'medium' });
  });

  it('resumes the run after Approve with an approval-responded part', async () => {
    const user = userEvent.setup();
    const { transport, sendMessages } = resumedTransport(
      'call-approval',
      { listingId: '123', opened: true },
      'Continuing after approval.',
    );

    renderEn(
      <AgentChat
        sessionId="session-approval"
        transport={transport}
        initialMessages={approvalMessages()}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Approve' }));

    // `sendAutomaticallyWhen` drives the follow-up request; nothing else sends.
    expect(await screen.findByText('Continuing after approval.')).toBeInTheDocument();
    expect(sendMessages).toHaveBeenCalledTimes(1);

    const sent = sendMessages.mock.calls[0]?.[0]?.messages ?? [];
    const toolPart = sent
      .flatMap((message) => message.parts)
      .find((part) => isToolUIPart(part) && part.toolCallId === 'call-approval');

    expect(toolPart).toMatchObject({
      state: 'approval-responded',
      approval: { id: 'a1', approved: true },
    });
  });

  it('disables the composer while an approval is pending', () => {
    renderEn(
      <AgentChat
        sessionId="session-approval-wait"
        transport={emptyTransport()}
        initialMessages={approvalMessages()}
      />,
    );

    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    // Stopping cannot cancel an approval wait, so Stop is hidden entirely.
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Approve or deny the tool call above to continue.'),
    ).toBeInTheDocument();
  });

  it('hides Stop while a live run waits for approval', async () => {
    const user = userEvent.setup();
    const { transport } = approvalWaitTransport();

    renderEn(<AgentChat sessionId="session-approval-live" transport={transport} resume={false} />);

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Research wall art');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    // The run streams the approval request and then waits; the stream stays
    // open, so the chat is still busy while the answer is missing.
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Approve or deny the tool call above to continue.'),
    ).toBeInTheDocument();
  });

  it('does not keep a settled message researching after an interrupted run', () => {
    const initialMessages: AgentUIMessage[] = [
      {
        id: 'interrupted-user',
        role: 'user',
        parts: [{ type: 'text', text: 'Research mugs.' }],
      },
      {
        id: 'interrupted-assistant',
        role: 'assistant',
        parts: [
          {
            type: 'reasoning',
            id: 'r-interrupted',
            text: 'Checking demand.',
            state: 'streaming',
          },
        ],
      },
    ];

    renderEn(
      <AgentChat
        sessionId="session-interrupted"
        initialMessages={initialMessages}
        transport={emptyTransport()}
        resume={false}
      />,
    );

    // Nothing is streaming, so a part persisted mid-run must settle the group.
    expect(screen.getByRole('button', { name: /Researched · 1 steps/ })).toBeInTheDocument();
    expect(screen.queryByText(/Researching/)).toBeNull();
  });

  it('keeps the composer usable when an approval part is malformed', async () => {
    const user = userEvent.setup();

    renderEn(
      <AgentChat
        sessionId="session-broken-approval"
        transport={emptyTransport()}
        initialMessages={[
          {
            id: 'broken-approval-assistant',
            role: 'assistant',
            parts: [
              {
                type: 'tool-open_listing',
                toolCallId: 'call-malformed',
                state: 'approval-requested',
                input: { listingId: '123' },
              } as unknown as AgentUIMessage['parts'][number],
            ],
          },
        ]}
      />,
    );

    const composer = screen.getByRole('textbox', { name: 'Message' });
    expect(composer).not.toBeDisabled();
    await user.type(composer, 'Research wall art');
    expect(composer).toHaveValue('Research wall art');
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
  });

  it('disables sending when no enabled provider is configured', async () => {
    const user = userEvent.setup();

    renderEn(
      <AgentChat sessionId="session-no-provider" transport={emptyTransport()} providers={[]} />,
    );

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Research wall art');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.getByText('No AI provider configured. Add one in settings.')).toBeInTheDocument();
  });

  it('sends the initial prompt again when the session changes', async () => {
    const sendMessages = vi.fn(
      async (_options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0]) =>
        closedStream(),
    );
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages,
      reconnectToStream: async () => null,
    };

    const { rerender } = renderEn(
      <AgentChat sessionId="session-a" transport={transport} initialPrompt="First goal" />,
    );

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });

    rerender(<AgentChat sessionId="session-b" transport={transport} initialPrompt="Second goal" />);

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(2);
    });
    expect(JSON.stringify(sendMessages.mock.calls[1]?.[0]?.messages)).toContain('Second goal');
  });

  it('renders a caller-supplied composer instead of the built-in one', async () => {
    const user = userEvent.setup();
    const sendMessages = vi.fn(
      async (_options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0]) =>
        closedStream(),
    );
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages,
      reconnectToStream: async () => null,
    };
    let result: boolean | undefined;

    renderEn(
      <AgentChat
        sessionId="session-custom-composer"
        transport={transport}
        resume={false}
        renderComposer={(api) => (
          <button
            type="button"
            onClick={() => {
              void api.send('Research wall art').then((sent) => {
                result = sent;
              });
            }}
          >
            Custom send
          </button>
        )}
      />,
    );

    // The built-in textarea and its Send button are replaced, not duplicated.
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Custom send' }));

    await waitFor(() => {
      expect(sendMessages).toHaveBeenCalledTimes(1);
    });
    expect(JSON.stringify(sendMessages.mock.calls[0]?.[0]?.messages)).toContain(
      'Research wall art',
    );
    await waitFor(() => {
      expect(result).toBe(true);
    });
  });

  it('rejects a custom composer send when no provider is configured', async () => {
    const user = userEvent.setup();
    const sendMessages = vi.fn(
      async (_options: Parameters<ChatTransport<AgentUIMessage>['sendMessages']>[0]) =>
        closedStream(),
    );
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages,
      reconnectToStream: async () => null,
    };
    let result: boolean | undefined;

    renderEn(
      <AgentChat
        sessionId="session-custom-no-provider"
        transport={transport}
        providers={[]}
        resume={false}
        renderComposer={(api) => (
          <button
            type="button"
            onClick={() => {
              void api.send('Research wall art').then((sent) => {
                result = sent;
              });
            }}
          >
            Custom send
          </button>
        )}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Custom send' }));

    await waitFor(() => {
      expect(result).toBe(false);
    });
    expect(sendMessages).not.toHaveBeenCalled();
  });

  it('shows the destructive error banner and keeps the prompt', async () => {
    const user = userEvent.setup();
    const transport: ChatTransport<AgentUIMessage> = {
      sendMessages: async () => {
        throw new Error('Connector exploded');
      },
      reconnectToStream: async () => null,
    };

    renderEn(<AgentChat sessionId="session-error" transport={transport} />);

    const composer = screen.getByRole('textbox', { name: 'Message' });
    await user.type(composer, 'Research wall art');
    await user.click(screen.getByRole('button', { name: 'Send' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Agent request failed');
    expect(alert).toHaveTextContent('Connector exploded');
    expect(composer).toHaveValue('Research wall art');
  });
});
