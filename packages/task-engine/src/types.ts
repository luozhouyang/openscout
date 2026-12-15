/** Lifecycle status shared by tasks and steps. */
export type TaskStatus =
  | 'pending'
  | 'running'
  | 'waiting_for_browser'
  | 'paused'
  | 'retry_scheduled'
  | 'blocked'
  | 'completed'
  | 'partial'
  | 'failed'
  | 'cancelled';

export type TaskFailureKind =
  | 'transient'
  | 'rate_limited'
  | 'needs_user'
  | 'ingestion'
  | 'invalid_input'
  | 'permanent';

export type TaskJsonValue =
  | string
  | number
  | boolean
  | null
  | TaskJsonValue[]
  | { [key: string]: TaskJsonValue };

export type TaskJsonObject = { [key: string]: TaskJsonValue };

/**
 * Normalized task failure. Domain adapters may alias this to their own
 * contract type; the shape is intentionally JSON-safe and persistence-ready.
 */
export interface TaskFailure {
  code: string;
  kind: TaskFailureKind;
  message: string;
  stage: string;
  retryable: boolean;
  retryAfterMs?: number | undefined;
  attempt: number;
  pageIndex?: number | undefined;
  platform?: string | undefined;
  context?: TaskJsonObject | undefined;
}

/** Minimal task shape the engine needs to reason about lifecycle state. */
export interface TaskEntity {
  id: string;
  status: TaskStatus;
  progress?: number | undefined;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  createdAt?: string | undefined;
  lastFailure?: TaskFailure | undefined;
  lastStage?: string | undefined;
  lastProgressMessage?: string | undefined;
  lastActivityAt?: string | undefined;
  nextAttemptAt?: string | undefined;
  attemptCount?: number | undefined;
}

/** Minimal task-step shape the engine needs to execute and recover steps. */
export interface TaskStepEntity {
  id: string;
  taskId: string;
  name: string;
  status: TaskStatus;
  input?: unknown;
  output?: unknown;
  startedAt?: string | undefined;
  completedAt?: string | undefined;
  error?: string | undefined;
  errorCode?: string | undefined;
  failure?: TaskFailure | undefined;
  retryCount?: number | undefined;
}

/** Keys used to bound concurrency by the kind of resource an operation uses. */
export type ResourceKey =
  | 'browser_collection'
  | 'external_api'
  | 'llm'
  | 'sqlite_write'
  | 'cpu_analysis';

export interface StepExecutionSuccess {
  readonly ok: true;
  readonly stepId: string;
  readonly attempts: number;
  readonly durationMs: number;
  readonly value: unknown;
}

export interface StepExecutionFailure {
  readonly ok: false;
  readonly stepId: string;
  readonly attempts: number;
  readonly durationMs: number;
  readonly error: Error;
}

export type StepExecutionResult = StepExecutionSuccess | StepExecutionFailure;

export interface ExecuteStepInput {
  stepId: string;
  handler: () => unknown | Promise<unknown>;
  maxRetries: number;
  retryDelayMs: number;
}

export interface TaskExecutorOptions {
  maxRetries: number;
  retryDelayMs: number;
  resource: ResourceKey;
}

export interface RecoveryReport {
  /** Tasks moved from `running` to `paused`. */
  pausedTaskIds: string[];
  /** Steps moved from `running` back to `pending`. */
  requeuedStepIds: string[];
  /** Tasks with no recovery changes this pass. */
  skippedTaskIds: string[];
}
