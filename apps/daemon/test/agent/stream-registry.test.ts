import { describe, expect, it, vi } from 'vitest';

import { AgentStreamRegistry, MAX_STREAM_CHUNKS } from '../../src/agent/stream-registry.ts';

describe('AgentStreamRegistry', () => {
  it('forwards chunks with increasing sequence numbers and replays them', () => {
    const send = vi.fn();
    const registry = new AgentStreamRegistry();
    registry.open('run-1', { send });

    const start = { type: 'start', messageId: 'm1' };
    const delta = { type: 'text-delta', id: 't1', delta: 'hi' };
    registry.push('run-1', start);
    registry.push('run-1', delta);

    expect(send).toHaveBeenNthCalledWith(1, 'agent.stream', {
      runId: 'run-1',
      seq: 0,
      chunk: start,
    });
    expect(send).toHaveBeenNthCalledWith(2, 'agent.stream', {
      runId: 'run-1',
      seq: 1,
      chunk: delta,
    });

    const replay = registry.reconnect('run-1');
    expect(replay).toEqual({ runId: 'run-1', chunks: [start, delta], closed: false });
  });

  it('does not forward or replay chunks across runs', () => {
    const first = vi.fn();
    const second = vi.fn();
    const registry = new AgentStreamRegistry();
    registry.open('run-1', { send: first });
    registry.open('run-2', { send: second });

    registry.push('run-1', { type: 'text-delta', id: 't1', delta: 'one' });

    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(registry.reconnect('run-2')?.chunks).toEqual([]);
  });

  it('buffers but does not send to a destroyed sender', () => {
    const send = vi.fn();
    const registry = new AgentStreamRegistry();
    registry.open('run-1', { send, isDestroyed: () => true });

    registry.push('run-1', { type: 'text-delta', id: 't1', delta: 'hi' });

    expect(send).not.toHaveBeenCalled();
    expect(registry.reconnect('run-1')?.chunks).toHaveLength(1);
  });

  it('keeps the newest chunks and monotonic seq when the buffer overflows', () => {
    const send = vi.fn();
    const registry = new AgentStreamRegistry();
    registry.open('run-1', { send });

    const total = MAX_STREAM_CHUNKS + 5;
    for (let index = 0; index < total; index += 1) {
      registry.push('run-1', { type: 'text-delta', id: 't1', delta: String(index) });
    }

    const replay = registry.reconnect('run-1');
    expect(replay?.chunks).toHaveLength(MAX_STREAM_CHUNKS);
    expect(replay?.chunks[0]).toEqual({ type: 'text-delta', id: 't1', delta: '5' });
    expect(replay?.chunks.at(-1)).toEqual({
      type: 'text-delta',
      id: 't1',
      delta: String(total - 1),
    });

    const lastCall = send.mock.calls.at(-1);
    expect(lastCall?.[1]).toMatchObject({ runId: 'run-1', seq: total - 1 });
  });

  it('ignores pushes after close and reports the closed flag', () => {
    const send = vi.fn();
    const registry = new AgentStreamRegistry();
    registry.open('run-1', { send });
    registry.push('run-1', { type: 'start' });

    registry.close('run-1');
    registry.push('run-1', { type: 'finish' });

    expect(send).toHaveBeenCalledTimes(1);
    expect(registry.reconnect('run-1')).toEqual({
      runId: 'run-1',
      chunks: [{ type: 'start' }],
      closed: true,
    });
  });

  it('returns copies so callers cannot mutate the internal buffer', () => {
    const registry = new AgentStreamRegistry();
    registry.open('run-1', { send: vi.fn() });
    registry.push('run-1', { type: 'text-delta', id: 't1', delta: 'hi' });

    const replay = registry.reconnect('run-1');
    replay?.chunks.pop();

    expect(registry.reconnect('run-1')?.chunks).toHaveLength(1);
  });

  it('returns undefined for unknown runs and forgets disposed runs', () => {
    const registry = new AgentStreamRegistry();
    expect(registry.reconnect('missing')).toBeUndefined();

    registry.open('run-1', { send: vi.fn() });
    registry.close('run-1');
    registry.dispose('run-1');

    expect(registry.reconnect('run-1')).toBeUndefined();
  });
});
