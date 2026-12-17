/**
 * Replay buffer for one agent run's UI-message chunks.
 *
 * The main process forwards every AI SDK `UIMessageChunk` to the renderer over
 * `agent.stream` and keeps a bounded copy so a renderer that reloads (or a
 * window that reconnects) can replay the visible part of an in-flight run.
 *
 * The registry is deliberately IPC-agnostic: it only needs something with a
 * `send` method, which keeps it testable without Electron.
 */

/** Minimal sender port; the main process passes a `WebContents`. */
export interface StreamSender {
  send(channel: string, payload: unknown): void;
  /** Electron's `WebContents.isDestroyed`; optional so tests can pass `{ send }`. */
  isDestroyed?(): boolean;
}

export interface StreamReplay {
  runId: string;
  /** A copy of the buffered chunks, oldest first. Safe for the caller to mutate. */
  chunks: unknown[];
  /** True once the run has finished; the buffer is no longer appended to. */
  closed: boolean;
}

interface RunState {
  chunks: unknown[];
  sender: StreamSender;
  closed: boolean;
  /**
   * Kept separately from `chunks.length` because the buffer drops its oldest
   * entries once it is full; sequence numbers must still increase monotonically.
   */
  nextSeq: number;
}

/** Bounded replay buffer; oldest chunks are dropped first. */
export const MAX_STREAM_CHUNKS = 10_000;

export const AGENT_STREAM_CHANNEL = 'agent.stream';

export class AgentStreamRegistry {
  readonly #runs = new Map<string, RunState>();

  /** Starts (or restarts) the buffer for a run. */
  open(runId: string, sender: StreamSender): void {
    this.#runs.set(runId, { chunks: [], sender, closed: false, nextSeq: 0 });
  }

  /**
   * Buffers a chunk and forwards it to the sender with the next sequence
   * number. Chunks pushed after `close` are ignored, as is forwarding to a
   * destroyed sender (the buffer still records them).
   */
  push(runId: string, chunk: unknown): void {
    const run = this.#runs.get(runId);
    if (run === undefined || run.closed) return;

    const seq = run.nextSeq;
    run.nextSeq += 1;
    run.chunks.push(chunk);
    if (run.chunks.length > MAX_STREAM_CHUNKS) {
      run.chunks.splice(0, run.chunks.length - MAX_STREAM_CHUNKS);
    }

    if (run.sender.isDestroyed?.() === true) return;
    try {
      run.sender.send(AGENT_STREAM_CHANNEL, { runId, seq, chunk });
    } catch {
      // A renderer can be torn down between the destroyed check and the send.
      // The run must keep going; replay covers a window that comes back.
    }
  }

  /** Returns the replay for a run, or `undefined` if the run is unknown. */
  reconnect(runId: string): StreamReplay | undefined {
    const run = this.#runs.get(runId);
    if (run === undefined) return undefined;
    return { runId, chunks: [...run.chunks], closed: run.closed };
  }

  /** Marks a run finished so later `push` calls are ignored. */
  close(runId: string): void {
    const run = this.#runs.get(runId);
    if (run !== undefined) run.closed = true;
  }

  /**
   * Drops a run's buffer entirely. Used once a run is terminal and the
   * session→run index has been cleared, so long app sessions do not retain
   * every historical chunk buffer.
   */
  dispose(runId: string): void {
    this.#runs.delete(runId);
  }
}
