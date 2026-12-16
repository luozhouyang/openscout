import type { AgentEvent } from '@openscout/contracts';

export interface MapStreamOptions {
  sessionId: string;
  messageId: string;
  /**
   * Tool whose call ends the run successfully. When set, a `stop-condition`
   * finish that did not call this tool means a step/token budget stopped the
   * run before the final report, which is a failure rather than a success.
   */
  finalTool?: string;
}

const BUDGET_STOP_MESSAGE = 'run stopped before the final report (step or token budget exhausted)';
const APPROVAL_STOP_MESSAGE = 'run stopped for tool approval';
const CLIENT_TOOL_STOP_MESSAGE = 'tool call requires a client-side result';

function errorText(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback;
  const text = value instanceof Error ? value.message : String(value);
  return text.length > 0 ? text : fallback;
}

/**
 * Maps the AI SDK `fullStream` parts of a `ToolLoopAgent` run onto the shared
 * `AgentEvent` contract.
 *
 * Exactly one terminal event is emitted: `completed` when the stream finishes
 * cleanly, `cancelled` when the run is aborted, `failed` when the model stream
 * errors, any tool call errors, a tool call waits for approval, a tool call
 * needs a result from a tool without an `execute` function, or a stop condition
 * (step/token budget) ends the run before the configured final tool was called.
 * A stream that ends without a `finish` part is treated as a failure (a silent
 * success would be persisted as a completed run).
 */
export async function* mapStreamToAgentEvents(
  stream: AsyncIterable<unknown>,
  options: MapStreamOptions,
): AsyncGenerator<AgentEvent> {
  let terminal = false;
  let failure: string | undefined;
  let finalToolCalled = false;
  const preliminaryResults = new Set<string>();

  try {
    for await (const raw of stream) {
      const part = raw as Record<string, unknown>;
      switch (part.type) {
        case 'text-delta':
          yield {
            type: 'message.delta',
            sessionId: options.sessionId,
            messageId: options.messageId,
            delta: String(part.text ?? part.delta ?? ''),
          };
          break;
        case 'tool-call':
          if (part.toolName === options.finalTool) {
            finalToolCalled = true;
          }
          yield {
            type: 'tool.called',
            sessionId: options.sessionId,
            toolCallId: String(part.toolCallId),
            tool: String(part.toolName),
            input: part.input,
          };
          break;
        case 'tool-result': {
          const toolCallId = String(part.toolCallId);
          if (part.preliminary === true) {
            if (preliminaryResults.has(toolCallId)) break;
            preliminaryResults.add(toolCallId);
          }
          yield {
            type: 'tool.result',
            sessionId: options.sessionId,
            toolCallId,
            output: part.output,
          };
          break;
        }
        case 'tool-error':
          failure = errorText(part.error, 'tool failed');
          yield {
            type: 'tool.result',
            sessionId: options.sessionId,
            toolCallId: String(part.toolCallId),
            error: failure,
          };
          break;
        case 'abort':
          if (terminal) break;
          terminal = true;
          yield { type: 'cancelled', sessionId: options.sessionId };
          break;
        case 'error':
          if (terminal) break;
          terminal = true;
          failure = errorText(part.error, 'model stream failed');
          yield {
            type: 'failed',
            sessionId: options.sessionId,
            error: failure,
          };
          break;
        case 'finish':
          if (!terminal) {
            terminal = true;
            if (failure !== undefined) {
              yield { type: 'failed', sessionId: options.sessionId, error: failure };
            } else if (part.stoppedBy === 'approval') {
              // A pending approval blocks the tool call, so the run did not
              // produce its result. This must never be persisted as success,
              // even when the blocked tool is the final-report tool.
              yield {
                type: 'failed',
                sessionId: options.sessionId,
                error: APPROVAL_STOP_MESSAGE,
              };
            } else if (part.stoppedBy === 'tool-without-execute') {
              // The loop is waiting for a client-side tool result that this
              // runtime never provides, so the run cannot complete.
              yield {
                type: 'failed',
                sessionId: options.sessionId,
                error: CLIENT_TOOL_STOP_MESSAGE,
              };
            } else if (
              part.stoppedBy === 'stop-condition' &&
              options.finalTool !== undefined &&
              !finalToolCalled
            ) {
              // A step cap or token budget is a stop condition too, so the
              // run only succeeds on that path when the final tool ran.
              yield { type: 'failed', sessionId: options.sessionId, error: BUDGET_STOP_MESSAGE };
            } else {
              yield { type: 'completed', sessionId: options.sessionId };
            }
          }
          break;
      }
    }
  } catch (error) {
    if (!terminal) {
      terminal = true;
      yield {
        type: 'failed',
        sessionId: options.sessionId,
        error: errorText(error, 'model stream failed'),
      };
    }
  }

  if (!terminal) {
    yield {
      type: 'failed',
      sessionId: options.sessionId,
      error: 'model stream ended without finish',
    };
  }
}
