import type { Context } from 'hono';

export interface ApiErrorBody {
  code: string;
  message: string;
  retryable: boolean;
  context?: Record<string, unknown>;
}

interface ValidationIssue {
  path: readonly PropertyKey[];
  message: string;
}

interface ValidationResult {
  success: boolean;
  error?: { issues: readonly ValidationIssue[] };
}

/** Shared @hono/zod-validator failure hook returning the daemon error envelope. */
export function validationHook(result: ValidationResult, c: Context) {
  if (result.success) {
    return;
  }
  return c.json(
    {
      error: {
        code: 'INVALID_INPUT',
        message: 'Request validation failed',
        retryable: false,
        context: {
          issues: (result.error?.issues ?? []).slice(0, 8).map((issue) => ({
            path: issue.path.map(String).join('.'),
            message: issue.message,
          })),
        },
      },
    },
    400,
  );
}
