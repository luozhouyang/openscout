import type { TaskRecord } from '../../host/storage/db.ts';
import type { CheckpointStore } from '../../host/storage/checkpoint-store.ts';
import type { TaskStore } from '../../host/storage/task-store.ts';

import {
  CheckpointManager,
  encodeDoneCheckpoint,
  encodePageCheckpoint,
  parsePageCheckpoint,
} from './checkpoints.ts';

export interface RecoverInterruptedTasksOptions {
  store: TaskStore;
  checkpoints?: CheckpointStore;
  now?: () => string;
}

export interface RecoverySummary {
  recovered: TaskRecord[];
  /** Tasks that kept a resumable checkpoint. */
  withCheckpoint: string[];
  /** Next page to collect for every recovered task (0 when none was stored). */
  resumePages: Record<string, number>;
}

/**
 * Requeues tasks that were running when the browser or extension stopped.
 *
 * MV3 may terminate the background worker at any time, so `running` is only a
 * hint. On startup those tasks are moved back to `accepted`; the scheduler then
 * starts them again from the furthest persisted checkpoint. Repeated runs are
 * idempotent because no task remains `running` after the first pass.
 */
export async function recoverInterruptedTasks(
  options: RecoverInterruptedTasksOptions,
): Promise<RecoverySummary> {
  const now = options.now ?? (() => new Date().toISOString());
  const interrupted = (await options.store.listByStatus('running')).filter(
    // Quick adds and user-assisted sessions are not dispatcher tasks. A
    // running session is owned by a live content script; re-queueing it here
    // would silently turn every later append into a no-op after one minute.
    (task) => task.kind !== 'quick' && task.kind !== 'session',
  );
  const recovered: TaskRecord[] = [];
  const withCheckpoint: string[] = [];
  const resumePages: Record<string, number> = {};

  for (const task of interrupted) {
    const record = await options.checkpoints?.get(task.taskId);
    const manager =
      options.checkpoints === undefined
        ? undefined
        : new CheckpointManager(options.checkpoints, now);
    const resume = await manager?.read(task.taskId, task.checkpoint);
    const hadCheckpoint = task.checkpoint !== undefined || record !== undefined;

    const pageIndex =
      resume?.pageIndex ?? parsePageCheckpoint(task.checkpoint) ?? record?.pageIndex ?? 0;
    const checkpoint = resume?.done
      ? encodeDoneCheckpoint(pageIndex)
      : (resume?.cursor ??
        task.checkpoint ??
        record?.cursor ??
        (hadCheckpoint ? encodePageCheckpoint(pageIndex) : undefined));

    const next: TaskRecord = {
      ...task,
      status: 'accepted',
      // Keep the original queue timestamp: rewriting `updatedAt` to now would
      // make the newest interrupted task jump ahead of older queued work.
      updatedAt: task.updatedAt,
      ...(checkpoint === undefined ? {} : { checkpoint }),
    };
    if (!hadCheckpoint) {
      delete next.checkpoint;
    }
    await options.store.put(next);
    recovered.push(next);
    resumePages[task.taskId] = pageIndex;

    if (hadCheckpoint) {
      withCheckpoint.push(task.taskId);
    }
    if (manager !== undefined && hadCheckpoint && checkpoint !== undefined) {
      const recordPage = record?.pageIndex ?? parsePageCheckpoint(record?.cursor);
      if (resume?.done) {
        if (record?.cursor !== checkpoint) {
          await manager.commitDone(
            task.taskId,
            pageIndex,
            record?.url === undefined ? {} : { url: record.url },
          );
        }
      } else if (record === undefined || pageIndex > (recordPage ?? 0)) {
        // Do not rewrite an existing checkpoint: it may carry the page's
        // pending pagination decision, which resume must still apply.
        await manager.commitPage(task.taskId, pageIndex, {
          cursor: checkpoint,
          ...(record?.url === undefined ? {} : { url: record.url }),
        });
      }
    }
  }

  return { recovered, withCheckpoint, resumePages };
}
