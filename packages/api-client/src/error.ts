import type { ApiErrorBody } from '@openscout/api-schema';

export class ApiError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly context: Record<string, unknown> | undefined;

  constructor(body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiError';
    this.code = body.code;
    this.retryable = body.retryable;
    this.context = body.context;
  }
}
