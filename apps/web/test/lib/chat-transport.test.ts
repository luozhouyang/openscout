import type {
  AgentChatReconnectOutput,
  AgentChatStartInput,
  AgentStreamEvent,
} from '@openscout/contracts';
import type { UIMessageChunk } from 'ai';
import { describe, expect, it } from 'vitest';

import type { AgentUIMessage } from '../../src/features/agent/types';
import {
  IpcChatTransport,
  type AgentChatInvoke,
  type AgentStreamSubscribe,
} from '../../src/lib/chat-transport';

type AgentChatChannel = 'agent.chat.start' | 'agent.chat.cancel' | 'agent.chat.reconnect';

const USER_MESSAGE: AgentUIMessage = {
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text: 'hi' }],
};

interface InvokeCall {
  channel: AgentChatChannel;
  input: unknown;
}

interface FakeInvokeOptions {
  runId?: string;
  reconnect?: AgentChatReconnectOutput;
  startError?: Error;
  calls?: InvokeCall[];
}

function createFakeInvoke(options: FakeInvokeOptions = {}): AgentChatInvoke {
  function invoke(
    channel: 'agent.chat.start',
    input: AgentChatStartInput,
  ): Promise<{ runId: string }>;
  function invoke(
    channel: 'agent.chat.cancel',
    input: { sessionId: string; runId: string },
  ): Promise<{ cancelled: boolean }>;
  function invoke(
    channel: 'agent.chat.reconnect',
    input: { sessionId: string },
  ): Promise<AgentChatReconnectOutput>;
  function invoke(channel: AgentChatChannel, input: unknown): Promise<unknown> {
    options.calls?.push({ channel, input });
    switch (channel) {
      case 'agent.chat.start':
        return options.startError === undefined
          ? Promise.resolve({ runId: options.runId ?? 'run-1' })
          : Promise.reject(options.startError);
      case 'agent.chat.cancel':
        return Promise.resolve({ cancelled: true });
      case 'agent.chat.reconnect':
        return Promise.resolve(options.reconnect ?? { chunks: [] });
    }
  }
  return invoke;
}

interface FakeSubscribe {
  subscribe: AgentStreamSubscribe;
  emit: (payload: AgentStreamEvent) => void;
  subscribeCount: () => number;
  unsubscribeCount: () => number;
}

function createFakeSubscribe(): FakeSubscribe {
  const listeners = new Set<(payload: AgentStreamEvent) => void>();
  let subscribeCount = 0;
  let unsubscribeCount = 0;

  return {
    subscribe: (_event, listener) => {
      subscribeCount += 1;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        unsubscribeCount += 1;
      };
    },
    emit: (payload) => {
      for (const listener of [...listeners]) {
        listener(payload);
      }
    },
    subscribeCount: () => subscribeCount,
    unsubscribeCount: () => unsubscribeCount,
  };
}

function createHarness(options: FakeInvokeOptions = {}) {
  const calls: InvokeCall[] = [];
  const subscribe = createFakeSubscribe();
  const transport = new IpcChatTransport({
    invoke: createFakeInvoke({ ...options, calls }),
    subscribe: subscribe.subscribe,
    sessionId: 's1',
  });
  return { transport, calls, subscribe };
}

function sendInput(abortSignal?: AbortSignal) {
  return {
    trigger: 'submit-message' as const,
    chatId: 's1',
    messageId: undefined,
    messages: [USER_MESSAGE],
    abortSignal,
  };
}

async function readChunkTypes(stream: ReadableStream<UIMessageChunk>): Promise<string[]> {
  const reader = stream.getReader();
  const types: string[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    types.push(value.type);
  }
  return types;
}

describe('IpcChatTransport', () => {
  it('streams agent.stream chunks in order', async () => {
    const { transport, subscribe } = createHarness();

    const stream = await transport.sendMessages(sendInput());

    subscribe.emit({ runId: 'run-1', seq: 0, chunk: { type: 'start', messageId: 'a1' } });
    subscribe.emit({ runId: 'run-1', seq: 1, chunk: { type: 'text-start', id: 't1' } });
    subscribe.emit({
      runId: 'run-1',
      seq: 2,
      chunk: { type: 'text-delta', id: 't1', delta: 'hello' },
    });
    subscribe.emit({ runId: 'run-1', seq: 3, chunk: { type: 'text-end', id: 't1' } });
    subscribe.emit({ runId: 'run-1', seq: 4, chunk: { type: 'finish' } });

    expect(await readChunkTypes(stream)).toEqual([
      'start',
      'text-start',
      'text-delta',
      'text-end',
      'finish',
    ]);
  });

  it('ignores chunks that belong to another run', async () => {
    const { transport, subscribe } = createHarness();

    const stream = await transport.sendMessages(sendInput());

    subscribe.emit({ runId: 'run-1', seq: 0, chunk: { type: 'start' } });
    subscribe.emit({ runId: 'run-2', seq: 1, chunk: { type: 'text-start', id: 'other' } });
    subscribe.emit({ runId: 'run-2', seq: 2, chunk: { type: 'finish' } });
    subscribe.emit({ runId: 'run-1', seq: 3, chunk: { type: 'text-start', id: 't1' } });
    subscribe.emit({
      runId: 'run-1',
      seq: 4,
      chunk: { type: 'text-delta', id: 't1', delta: 'hi' },
    });
    subscribe.emit({ runId: 'run-1', seq: 5, chunk: { type: 'finish' } });

    expect(await readChunkTypes(stream)).toEqual(['start', 'text-start', 'text-delta', 'finish']);
  });

  it('cancels the started run and unsubscribes when the stream reader cancels', async () => {
    const { transport, calls, subscribe } = createHarness();

    const stream = await transport.sendMessages(sendInput());
    await stream.cancel();

    expect(calls).toContainEqual({
      channel: 'agent.chat.cancel',
      input: { sessionId: 's1', runId: 'run-1' },
    });
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('cancels using the run id returned by agent.chat.start', async () => {
    const { transport, calls } = createHarness({ runId: 'run-returned' });

    const stream = await transport.sendMessages(sendInput());
    await stream.cancel();

    const start = calls.find((call) => call.channel === 'agent.chat.start');
    const requestedRunId = (start?.input as { runId: string }).runId;
    expect(requestedRunId).not.toBe('run-returned');
    expect(calls).toContainEqual({
      channel: 'agent.chat.cancel',
      input: { sessionId: 's1', runId: 'run-returned' },
    });
  });

  it('cancels the run and unsubscribes when the abort signal fires', async () => {
    const { transport, calls, subscribe } = createHarness();
    const abortController = new AbortController();

    const stream = await transport.sendMessages(sendInput(abortController.signal));
    abortController.abort();

    expect(calls).toContainEqual({
      channel: 'agent.chat.cancel',
      input: { sessionId: 's1', runId: 'run-1' },
    });
    expect(subscribe.unsubscribeCount()).toBe(1);
    expect(await readChunkTypes(stream)).toEqual([]);
  });

  it('does not start or cancel when the signal is already aborted', async () => {
    const { transport, calls, subscribe } = createHarness();
    const abortController = new AbortController();
    abortController.abort();

    const stream = await transport.sendMessages(sendInput(abortController.signal));

    expect(calls.some((call) => call.channel === 'agent.chat.start')).toBe(false);
    expect(calls.some((call) => call.channel === 'agent.chat.cancel')).toBe(false);
    expect(subscribe.unsubscribeCount()).toBe(1);
    expect(await readChunkTypes(stream)).toEqual([]);
  });

  it('does not cancel after the run finishes normally', async () => {
    const { transport, calls, subscribe } = createHarness();
    const abortController = new AbortController();

    const stream = await transport.sendMessages(sendInput(abortController.signal));
    subscribe.emit({ runId: 'run-1', seq: 0, chunk: { type: 'finish' } });
    abortController.abort();

    expect(await readChunkTypes(stream)).toEqual(['finish']);
    expect(calls.some((call) => call.channel === 'agent.chat.cancel')).toBe(false);
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('settles once when a second terminal chunk arrives', async () => {
    const { transport, calls, subscribe } = createHarness();

    const stream = await transport.sendMessages(sendInput());
    subscribe.emit({ runId: 'run-1', seq: 0, chunk: { type: 'start' } });
    subscribe.emit({ runId: 'run-1', seq: 1, chunk: { type: 'finish' } });
    subscribe.emit({ runId: 'run-1', seq: 2, chunk: { type: 'finish' } });

    expect(await readChunkTypes(stream)).toEqual(['start', 'finish']);
    expect(calls.some((call) => call.channel === 'agent.chat.cancel')).toBe(false);
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('uses the chat id as the session id for start and cancel', async () => {
    const { transport, calls } = createHarness();

    const stream = await transport.sendMessages({ ...sendInput(), chatId: 'chat-9' });
    await stream.cancel();

    const start = calls.find((call) => call.channel === 'agent.chat.start');
    expect(start?.input).toMatchObject({ sessionId: 'chat-9' });
    expect(calls).toContainEqual({
      channel: 'agent.chat.cancel',
      input: { sessionId: 'chat-9', runId: 'run-1' },
    });
  });

  it('forwards provider and reasoning from the request body', async () => {
    const calls: InvokeCall[] = [];
    const invoke = createFakeInvoke({ calls });
    const transport = new IpcChatTransport({
      invoke,
      subscribe: () => () => {},
      sessionId: 's1',
    });

    await transport.sendMessages({
      chatId: 's1',
      messages: [USER_MESSAGE],
      trigger: 'submit-message',
      abortSignal: new AbortController().signal,
      body: { providerId: 'p1', reasoning: 'high' },
    } as Parameters<typeof transport.sendMessages>[0]);

    expect(calls[0]).toMatchObject({
      channel: 'agent.chat.start',
      input: { providerId: 'p1', reasoning: 'high' },
    });
  });

  it('unsubscribes and rethrows when agent.chat.start rejects', async () => {
    const { transport, subscribe } = createHarness({ startError: new Error('start failed') });

    await expect(transport.sendMessages(sendInput())).rejects.toThrow('start failed');
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('returns null from reconnectToStream when no run is active', async () => {
    const { transport, calls } = createHarness();

    expect(await transport.reconnectToStream({ chatId: 's1' })).toBeNull();
    expect(calls).toContainEqual({
      channel: 'agent.chat.reconnect',
      input: { sessionId: 's1' },
    });
  });

  it('replays every reconnected chunk and does not tail a terminal replay', async () => {
    const { transport, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [
          { type: 'start' },
          { type: 'text-start', id: 't1' },
          { type: 'text-delta', id: 't1', delta: 'hello' },
          { type: 'finish' },
        ],
      },
    });

    const stream = await transport.reconnectToStream({ chatId: 's1' });

    expect(stream).not.toBeNull();
    expect(await readChunkTypes(stream as ReadableStream<UIMessageChunk>)).toEqual([
      'start',
      'text-start',
      'text-delta',
      'finish',
    ]);
    expect(subscribe.subscribeCount()).toBe(0);
    expect(subscribe.unsubscribeCount()).toBe(0);
  });

  it('tails live chunks after a non-terminal replay and ignores foreign runs', async () => {
    const { transport, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [
          { type: 'text-start', id: 't1' },
          { type: 'text-delta', id: 't1', delta: 'replayed' },
        ],
      },
    });

    const stream = await transport.reconnectToStream({ chatId: 's1' });
    expect(stream).not.toBeNull();

    const reading = readChunkTypes(stream as ReadableStream<UIMessageChunk>);
    subscribe.emit({
      runId: 'run-2',
      seq: 0,
      chunk: { type: 'text-delta', id: 'other', delta: 'foreign' },
    });
    subscribe.emit({
      runId: 'run-1',
      seq: 1,
      chunk: { type: 'text-delta', id: 't1', delta: 'live' },
    });
    subscribe.emit({ runId: 'run-1', seq: 2, chunk: { type: 'finish' } });
    // A chunk arriving after the terminal one must not be enqueued.
    subscribe.emit({
      runId: 'run-1',
      seq: 3,
      chunk: { type: 'text-delta', id: 't1', delta: 'late' },
    });

    expect(await reading).toEqual(['text-start', 'text-delta', 'text-delta', 'finish']);
    expect(subscribe.subscribeCount()).toBe(1);
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('unsubscribes from the live tail when the reconnected reader cancels', async () => {
    const { transport, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [{ type: 'text-start', id: 't1' }],
      },
    });

    const stream = await transport.reconnectToStream({ chatId: 's1' });
    expect(stream).not.toBeNull();
    await (stream as ReadableStream<UIMessageChunk>).cancel();

    expect(subscribe.subscribeCount()).toBe(1);
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('cancels the live run when a resumed reader stops', async () => {
    const { transport, calls, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [{ type: 'text-start', id: 't1' }],
      },
    });

    const stream = await transport.reconnectToStream({ chatId: 's1' });
    expect(stream).not.toBeNull();
    await (stream as ReadableStream<UIMessageChunk>).cancel();

    expect(calls).toContainEqual({
      channel: 'agent.chat.cancel',
      input: { sessionId: 's1', runId: 'run-1' },
    });
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('does not cancel a run whose replay already ended', async () => {
    const { transport, calls, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [{ type: 'start' }, { type: 'finish' }],
      },
    });

    const stream = await transport.reconnectToStream({ chatId: 's1' });
    expect(stream).not.toBeNull();
    await (stream as ReadableStream<UIMessageChunk>).cancel();

    expect(calls.some((call) => call.channel === 'agent.chat.cancel')).toBe(false);
    expect(subscribe.unsubscribeCount()).toBe(0);
  });

  it('closes without cancelling when a resumed stream signal is already aborted', async () => {
    const { transport, calls, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [{ type: 'text-start', id: 't1' }],
      },
    });
    const abortController = new AbortController();
    abortController.abort();

    const stream = await transport.reconnectToStream({
      chatId: 's1',
      abortSignal: abortController.signal,
    });
    expect(stream).not.toBeNull();

    expect(await readChunkTypes(stream as ReadableStream<UIMessageChunk>)).toEqual(['text-start']);
    // `useChat` aborts the resume request when its cleanup runs (React
    // StrictMode double-invokes effects), so an already-aborted signal at
    // registration must close the stream without cancelling a live run.
    expect(calls.some((call) => call.channel === 'agent.chat.cancel')).toBe(false);
    expect(subscribe.unsubscribeCount()).toBe(1);
  });

  it('cancels the live run when a resumed stream is aborted', async () => {
    const { transport, calls, subscribe } = createHarness({
      reconnect: {
        runId: 'run-1',
        chunks: [],
      },
    });
    const abortController = new AbortController();

    const stream = await transport.reconnectToStream({
      chatId: 's1',
      abortSignal: abortController.signal,
    });
    expect(stream).not.toBeNull();
    abortController.abort();

    expect(calls).toContainEqual({
      channel: 'agent.chat.cancel',
      input: { sessionId: 's1', runId: 'run-1' },
    });
    expect(subscribe.unsubscribeCount()).toBe(1);
  });
});
