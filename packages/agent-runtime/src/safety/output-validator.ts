/**
 * Structured output validation for model responses (spec §17.3).
 *
 * A model response is applied only after it parses against its Zod schema.
 * Validation happens before any side effect: invalid output never yields a
 * partial value, and the caller receives `AGENT_ERROR` with safe diagnostics
 * (paths and schema messages, never the raw output).
 */

import { AppError } from '@openscout/shared';
import type { z } from 'zod';

export interface AgentOutputIssue {
  path: string;
  code: string;
  message: string;
}

export interface ValidateAgentOutputOptions {
  /** Human-readable name used in the error message, e.g. "research report". */
  label?: string;
}

export type SafeAgentOutputResult<T> = { ok: true; value: T } | { ok: false; error: AppError };

/**
 * Parses `output` with `schema`.
 *
 * @returns The schema's parsed value.
 * @throws AppError `AGENT_ERROR` when parsing fails.
 */
export function validateAgentOutput<T>(
  schema: z.ZodType<T>,
  output: unknown,
  options: ValidateAgentOutputOptions = {},
): T {
  const result = schema.safeParse(output);
  if (result.success) {
    return result.data;
  }

  const issues: AgentOutputIssue[] = result.error.issues.map((issue) => ({
    path: issue.path.map(String).join('.'),
    code: String(issue.code),
    message: issue.message,
  }));
  const label = options.label === undefined ? 'agent output' : options.label;
  throw new AppError('AGENT_ERROR', `${label} failed schema validation`, {
    context: { issues },
  });
}

/** Non-throwing variant for callers that want to surface the error themselves. */
export function safeValidateAgentOutput<T>(
  schema: z.ZodType<T>,
  output: unknown,
  options: ValidateAgentOutputOptions = {},
): SafeAgentOutputResult<T> {
  try {
    return { ok: true, value: validateAgentOutput(schema, output, options) };
  } catch (error) {
    if (error instanceof AppError) {
      return { ok: false, error };
    }
    throw error;
  }
}
