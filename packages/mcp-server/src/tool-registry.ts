import { AppError } from '@openscout/shared';
import type { z } from 'zod';

/** Default per-call budget, matching the agent runtime (§13.3). */
export const DEFAULT_TOOL_TIMEOUT_MS = 60_000;

/**
 * Context supplied to a tool handler.
 *
 * `confirmed` is the mutation gate: a `mutates: true` tool must be called with
 * `confirmed === true`. The in-process client sets it after the AI SDK approval
 * policy has approved the call; the stdio MCP server requires the caller to send
 * an explicit `confirmed: true` argument.
 */
export interface ToolExecutionContext {
  confirmed?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
  sessionId?: string;
  toolCallId?: string;
}

/**
 * Static and behavioural description of one research tool.
 *
 * Inputs and outputs are Zod schemas so the same definition drives validation,
 * the AI SDK tool set, and the MCP server's advertised JSON schema. Handlers
 * receive already-validated input.
 */
export interface McpToolDefinition {
  name: string;
  description: string;
  /** Whether the tool changes external state and therefore needs approval. */
  mutates: boolean;
  input: z.ZodType;
  output: z.ZodType;
  timeoutMs?: number;
  handler(input: unknown, context: ToolExecutionContext): unknown;
}

/** Typed helper used by the tool modules to keep handler inputs inferred. */
export function defineTool<I, O>(definition: {
  name: string;
  description: string;
  mutates: boolean;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  timeoutMs?: number;
  handler(input: I, context: ToolExecutionContext): Promise<O> | O;
}): McpToolDefinition {
  return definition as unknown as McpToolDefinition;
}

function invalidInput(name: string, message: string): AppError {
  return new AppError('INVALID_INPUT', `Invalid input for tool "${name}": ${message}`);
}

function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map((issue) => {
      const path = issue.path.length === 0 ? 'input' : issue.path.join('.');
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

function cancellationError(name: string): AppError {
  return new AppError('TASK_CANCELLED', `Tool "${name}" was cancelled`, { retryable: false });
}

function timeoutError(name: string, timeoutMs: number): AppError {
  return new AppError('AGENT_ERROR', `Tool "${name}" timed out after ${timeoutMs}ms`, {
    retryable: true,
  });
}

/**
 * Sanitizes an unexpected handler failure.
 *
 * AppError messages are authored by this package and are safe to surface. Any
 * other error is replaced with a generic message: stacks, provider responses,
 * request bodies and API keys must never reach the model or the MCP client.
 */
function sanitizeError(name: string, error: unknown): AppError {
  if (error instanceof AppError) {
    return new AppError(error.code, error.message, { retryable: error.retryable });
  }
  return new AppError('AGENT_ERROR', `Tool "${name}" failed`, { retryable: false });
}

function guard<T>(
  name: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  work: () => Promise<T> | T,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const finish = (callback: () => void): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      signal?.removeEventListener('abort', onAbort);
      callback();
    };

    const onAbort = (): void => {
      finish(() => reject(cancellationError(name)));
    };

    if (signal?.aborted === true) {
      reject(cancellationError(name));
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    timer = setTimeout(() => {
      finish(() => reject(timeoutError(name, timeoutMs)));
    }, timeoutMs);
    // Do not keep the process alive solely for the timeout guard.
    timer.unref?.();

    void Promise.resolve()
      .then(work)
      .then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(sanitizeError(name, error))),
      );
  });
}

/**
 * The single in-process tool registry (§13.3).
 *
 * Both the AI SDK adapter and the stdio MCP server read tools from here, so
 * there is exactly one definition set. Unknown names fail with `AGENT_ERROR`;
 * mutating tools require explicit confirmation; every call is input-validated,
 * timeout-bounded and error-sanitized.
 */
export class ToolRegistry {
  private readonly tools = new Map<string, McpToolDefinition>();

  register(definition: McpToolDefinition): void {
    const name = definition.name.trim();
    if (name.length === 0) {
      throw new AppError('INVALID_INPUT', 'Tool name must not be empty');
    }
    if (this.tools.has(name)) {
      throw new AppError('INVALID_INPUT', `Tool "${name}" is already registered`);
    }
    this.tools.set(name, definition);
  }

  get(name: string): McpToolDefinition | undefined {
    return this.tools.get(name);
  }

  get names(): string[] {
    return [...this.tools.keys()];
  }

  get definitions(): McpToolDefinition[] {
    return [...this.tools.values()];
  }

  async call(name: string, input: unknown, context: ToolExecutionContext = {}): Promise<unknown> {
    const definition = this.tools.get(name);
    if (definition === undefined) {
      throw new AppError('AGENT_ERROR', `Unknown tool "${name}"`);
    }

    // Check the mutation gate before schema parsing: a mutating call without
    // confirmation must fail even when its shape is invalid.
    if (definition.mutates && context.confirmed !== true) {
      throw new AppError('INVALID_INPUT', `Tool "${name}" requires confirmed: true`);
    }

    const parsed = definition.input.safeParse(input);
    if (!parsed.success) {
      throw invalidInput(name, formatIssues(parsed.error));
    }

    const timeoutMs = context.timeoutMs ?? definition.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const result = await guard(name, timeoutMs, context.signal, () =>
      definition.handler(parsed.data, context),
    );

    const output = definition.output.safeParse(result);
    if (!output.success) {
      throw new AppError('AGENT_ERROR', `Tool "${name}" returned an invalid result`);
    }
    return output.data;
  }
}
