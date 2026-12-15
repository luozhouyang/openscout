import { AppError, isAppError } from '@product-scout/shared';
import pRetry from 'p-retry';

import { transition } from './state-machine.ts';
import type { TaskScheduler } from './scheduler.ts';
import { sharedTaskScheduler } from './scheduler.ts';
import type {
  ExecuteStepInput,
  StepExecutionResult,
  TaskEntity,
  TaskExecutorOptions,
  TaskStatus,
  TaskStepEntity,
} from './types.ts';
import type { UpdateStepInput, UpdateTaskInput } from './persistence/task-store.ts';

const TERMINAL_STATUSES: ReadonlySet<TaskStatus> = new Set([
  'completed',
  'partial',
  'failed',
  'cancelled',
]);

/**
 * Minimal persistence surface the executor needs. Any `TaskStore` satisfies
 * it; keeping it narrow lets the executor work with arbitrary domain entities.
 */
export interface TaskExecutorStore<
  TTask extends TaskEntity = TaskEntity,
  TStep extends TaskStepEntity = TaskStepEntity,
  TInput = unknown,
> {
  getTask(id: string): TTask | undefined;
  updateTask(id: string, patch: UpdateTaskInput<TInput>): void;
  listSteps(taskId: string): TStep[];
  updateStep(id: string, patch: UpdateStepInput): void;
}

/**
 * Only errors that explicitly opt into retrying are retried. This avoids
 * hammering an endpoint after a schema bug or a deterministic extraction
 * failure.
 */
export function isRetryableError(error: unknown): boolean {
  if (isAppError(error)) {
    return error.retryable;
  }

  if (typeof error === 'object' && error !== null && 'retryable' in error) {
    return (error as { retryable?: unknown }).retryable === true;
  }

  return false;
}

export function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

/**
 * Run a step handler with p-retry backoff. Never throws: failures are returned
 * as a result so callers can persist them and decide the task-level outcome.
 */
export async function executeStep(input: ExecuteStepInput): Promise<StepExecutionResult> {
  const retries = Math.max(0, Math.floor(input.maxRetries));
  const retryDelayMs = Math.max(0, input.retryDelayMs);
  const startedAt = Date.now();
  let attempts = 0;

  try {
    const value = await pRetry(
      async () => {
        attempts += 1;
        return await input.handler();
      },
      {
        retries,
        factor: 2,
        minTimeout: retryDelayMs,
        maxTimeout: Math.max(retryDelayMs, 30_000),
        shouldRetry: ({ error }) => isRetryableError(error),
      },
    );

    return {
      ok: true,
      stepId: input.stepId,
      attempts,
      durationMs: Date.now() - startedAt,
      value,
    };
  } catch (error) {
    return {
      ok: false,
      stepId: input.stepId,
      attempts,
      durationMs: Date.now() - startedAt,
      error: toError(error),
    };
  }
}

/**
 * Binds step execution to persistence and the resource scheduler. The public
 * `execute` signature mirrors the task brief; retry/backoff is delegated to
 * `executeStep`.
 *
 * A step handed over as `running` is treated as already claimed by
 * `TaskStore.claimNextStep`; the executor does not re-transition it. The task
 * status is re-read after the scheduler grants a slot, so cancellation while
 * queued prevents the handler from running.
 *
 * Retry backoff holds the resource slot for the whole attempt sequence. That is
 * intentional: a rate-limited browser step must not let another step race it.
 */
export class TaskExecutor<
  TTask extends TaskEntity = TaskEntity,
  TStep extends TaskStepEntity = TaskStepEntity,
  TInput = unknown,
> {
  constructor(
    private readonly store: TaskExecutorStore<TTask, TStep, TInput>,
    private readonly scheduler: TaskScheduler = sharedTaskScheduler,
  ) {}

  async execute(
    task: TTask,
    step: TStep,
    handler: () => unknown | Promise<unknown>,
    options: TaskExecutorOptions,
  ): Promise<StepExecutionResult> {
    if (isTerminalTaskStatus(task.status)) {
      throw new Error(`Cannot execute task ${task.id}: terminal status ${task.status}`);
    }

    const claimedStep = step.status === 'running';
    if (!claimedStep) {
      transition(step.status, 'running');
    }

    let skipPersistence = false;

    const result = await this.scheduler.schedule(options.resource, async () => {
      const latestTask = this.store.getTask(task.id);
      if (latestTask === undefined || isTerminalTaskStatus(latestTask.status)) {
        skipPersistence = true;
        const error = new AppError(
          'TASK_CANCELLED',
          `Task ${task.id} cannot run: ${
            latestTask === undefined ? 'task no longer exists' : `task is ${latestTask.status}`
          }`,
        );
        this.cancelStep(task.id, step.id, error);
        return {
          ok: false as const,
          stepId: step.id,
          attempts: 0,
          durationMs: 0,
          error,
        };
      }

      if (awaitingExplicitAuthorization(latestTask.status)) {
        skipPersistence = true;
        const error = new AppError(
          'INVALID_INPUT',
          `Task ${task.id} is ${latestTask.status} and cannot be resumed automatically`,
          { retryable: false },
        );
        return {
          ok: false as const,
          stepId: step.id,
          attempts: 0,
          durationMs: 0,
          error,
        };
      }

      if (resumableTaskStatus(latestTask.status)) {
        transition(latestTask.status, 'running');
        const patch: UpdateTaskInput<TInput> = { status: 'running' };
        if (latestTask.startedAt === undefined) {
          patch.startedAt = nowIso();
        }
        this.store.updateTask(task.id, patch);
      }

      if (!claimedStep) {
        const currentStep = this.store
          .listSteps(task.id)
          .find((candidate) => candidate.id === step.id);
        if (currentStep === undefined) {
          skipPersistence = true;
          return {
            ok: false as const,
            stepId: step.id,
            attempts: 0,
            durationMs: 0,
            error: new AppError('INTERNAL_ERROR', `Step ${step.id} no longer exists`),
          };
        }

        transition(currentStep.status, 'running');
        this.store.updateStep(step.id, { status: 'running', startedAt: nowIso() });
      }

      return executeStep({
        stepId: step.id,
        handler,
        maxRetries: options.maxRetries,
        retryDelayMs: options.retryDelayMs,
      });
    });

    if (skipPersistence) {
      return result;
    }

    const retryCount = (step.retryCount ?? 0) + result.attempts - 1;
    const completedAt = nowIso();

    if (result.ok) {
      this.store.updateStep(step.id, {
        status: 'completed',
        output: result.value,
        completedAt,
        retryCount,
      });
    } else {
      this.store.updateStep(step.id, {
        status: 'failed',
        error: result.error.message,
        completedAt,
        retryCount,
      });
    }

    return result;
  }

  private cancelStep(taskId: string, stepId: string, error: AppError): void {
    const current = this.store.listSteps(taskId).find((step) => step.id === stepId);
    if (current === undefined || isTerminalTaskStatus(current.status)) {
      return;
    }

    transition(current.status, 'cancelled');
    this.store.updateStep(stepId, {
      status: 'cancelled',
      error: error.message,
      completedAt: nowIso(),
    });
  }
}

/**
 * `blocked` requires a user action and `retry_scheduled` is driven by the
 * scheduler at its due time; the executor must not auto-resume either.
 */
function awaitingExplicitAuthorization(status: TaskStatus): boolean {
  return status === 'blocked' || status === 'retry_scheduled';
}

function resumableTaskStatus(status: TaskStatus): boolean {
  return status === 'pending' || status === 'paused' || status === 'waiting_for_browser';
}

function nowIso(): string {
  return new Date().toISOString();
}
