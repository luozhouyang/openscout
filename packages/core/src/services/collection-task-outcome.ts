import type { ResearchTaskStep, TaskStatus } from '@product-scout/contracts';

type OutcomeStep = Pick<ResearchTaskStep, 'status'>;

const IN_PROGRESS: ReadonlySet<TaskStatus> = new Set([
  'pending',
  'running',
  'waiting_for_browser',
  'paused',
]);

/**
 * Derives the task-level status from the platform collection steps.
 *
 * In-progress steps keep the task running; user blocks and scheduled retries
 * take precedence over partial terminal results so the task stays actionable.
 */
export function deriveCollectionOutcome(steps: readonly OutcomeStep[]): TaskStatus {
  if (steps.length === 0) {
    return 'running';
  }
  if (steps.some((step) => IN_PROGRESS.has(step.status))) {
    return 'running';
  }
  if (steps.some((step) => step.status === 'blocked')) {
    return 'blocked';
  }
  if (steps.some((step) => step.status === 'retry_scheduled')) {
    return 'retry_scheduled';
  }

  const completed = steps.filter((step) => step.status === 'completed').length;
  if (completed === steps.length) {
    return 'completed';
  }
  if (completed > 0) {
    return 'partial';
  }
  if (steps.every((step) => step.status === 'cancelled')) {
    return 'cancelled';
  }
  return 'failed';
}
