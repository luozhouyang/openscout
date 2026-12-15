import type { TaskStore } from './persistence/task-store.ts';
import type { RecoveryReport, TaskEntity, TaskStepEntity } from './types.ts';

const RECOVERY_PAGE_SIZE = 100;

/**
 * Reconcile persisted state after an application restart.
 *
 * - `running` tasks are paused and all of their `running` steps go back to
 *   `pending` (retryCount is preserved, because recovery is not a retry).
 * - `paused` tasks are also scanned so a crash between pause and requeue, or a
 *   normal pause mid-execution, cannot strand a running step.
 * - `waiting_for_browser` and `pending` tasks keep their status.
 * - Terminal tasks are never paused.
 * - Pause + step requeue happens in one store transaction per task, and the
 *   pass is idempotent.
 *
 * All runnable pages are visited; the default store limit cannot silently
 * truncate a large recovery.
 */
export async function recoverTasks<
  TTask extends TaskEntity = TaskEntity,
  TStep extends TaskStepEntity = TaskStepEntity,
  TInput = unknown,
>(
  store: TaskStore<TTask, TStep, TInput>,
  now: Date | string = new Date(),
): Promise<RecoveryReport> {
  assertValidDate(now);

  const report: RecoveryReport = {
    pausedTaskIds: [],
    requeuedStepIds: [],
    skippedTaskIds: [],
  };

  const seen = new Set<string>();
  let offset = 0;

  for (;;) {
    const page = store.listRunnableTasks(RECOVERY_PAGE_SIZE, offset);
    if (page.length === 0) {
      break;
    }

    let newTasks = 0;
    for (const task of page) {
      if (seen.has(task.id)) {
        continue;
      }

      seen.add(task.id);
      newTasks += 1;

      const result = store.recoverTask(task.id);
      if (result.paused) {
        report.pausedTaskIds.push(task.id);
      }
      report.requeuedStepIds.push(...result.requeuedStepIds);

      if (!result.paused && result.requeuedStepIds.length === 0) {
        report.skippedTaskIds.push(task.id);
      }
    }

    if (page.length < RECOVERY_PAGE_SIZE) {
      break;
    }

    // Guard against a store that ignores `offset`: never loop forever.
    if (newTasks === 0) {
      break;
    }

    offset += page.length;
  }

  return report;
}

function assertValidDate(value: Date | string): void {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('recoverTasks received an invalid timestamp');
  }
}
