import type { PlatformId } from './platform-id.ts';
import type { PlatformOperation, OperationOutput } from './operations.ts';
import {
  PlatformErrorSchema,
  type PlatformError,
  type PlatformPagination,
  type PlatformProvenance,
  type PlatformResult,
  type PlatformStatus,
} from './envelope.ts';
import { CONTRACT_VERSION } from './version.ts';

export interface PlatformResultInput<Op extends PlatformOperation> {
  platform: PlatformId;
  operation: Op;
  transport: 'http' | 'page';
  data?: OperationOutput<Op> | undefined;
  provenance: PlatformProvenance;
  warnings?: string[];
  completeness?: number | undefined;
  issues?: Array<{ code: string; message: string }>;
  error?: PlatformError | undefined;
  pagination?: PlatformPagination | undefined;
}

function base<Op extends PlatformOperation>(
  status: PlatformStatus,
  input: PlatformResultInput<Op>,
): PlatformResult<Op> {
  return {
    contractVersion: CONTRACT_VERSION,
    platform: input.platform,
    operation: input.operation,
    transport: input.transport,
    status,
    ...(input.data === undefined ? {} : { data: input.data }),
    provenance: input.provenance,
    warnings: input.warnings ?? [],
    ...(input.completeness === undefined ? {} : { completeness: input.completeness }),
    issues: input.issues ?? [],
    ...(input.error === undefined ? {} : { error: PlatformErrorSchema.parse(input.error) }),
    ...(input.pagination === undefined ? {} : { pagination: input.pagination }),
  };
}

function failure<Op extends PlatformOperation>(
  status: PlatformStatus,
  input: PlatformResultInput<Op>,
  error: PlatformError,
): PlatformResult<Op> {
  return base(status, { ...input, error });
}

export function success<Op extends PlatformOperation>(
  input: PlatformResultInput<Op>,
): PlatformResult<Op> {
  return base('success', input);
}

export function partial<Op extends PlatformOperation>(
  input: PlatformResultInput<Op>,
): PlatformResult<Op> {
  return base('partial', input);
}

export function unsupported<Op extends PlatformOperation>(
  input: PlatformResultInput<Op>,
  message = 'Operation is not supported',
): PlatformResult<Op> {
  return failure('unsupported', input, { code: 'UNSUPPORTED', message, retryable: false });
}

export function unavailable<Op extends PlatformOperation>(
  input: PlatformResultInput<Op>,
  message = 'Connector is unavailable',
): PlatformResult<Op> {
  return failure('unavailable', input, { code: 'CONNECTOR_UNAVAILABLE', message, retryable: true });
}

export function authRequired<Op extends PlatformOperation>(
  input: PlatformResultInput<Op>,
  message = 'Authentication is required',
): PlatformResult<Op> {
  return failure('auth_required', input, { code: 'AUTH_REQUIRED', message, retryable: false });
}

export function blocked<Op extends PlatformOperation>(
  input: PlatformResultInput<Op> & { error: PlatformError },
): PlatformResult<Op> {
  return failure('blocked', input, input.error);
}

export function rateLimited<Op extends PlatformOperation>(
  input: PlatformResultInput<Op>,
  message = 'Rate limited by platform',
): PlatformResult<Op> {
  return failure('rate_limited', input, { code: 'RATE_LIMITED', message, retryable: true });
}

export function failed<Op extends PlatformOperation>(
  input: PlatformResultInput<Op> & { error: PlatformError },
): PlatformResult<Op> {
  return failure('failed', input, input.error);
}
