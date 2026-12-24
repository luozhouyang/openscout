import {
  checkpointCore,
  compareExecutionCheckpoints,
  deriveExecutionId,
  executionFromTask,
  type ExecutionCheckpoint,
  type ExtensionExecutionRecord,
} from './execution-model.ts';
import type { TaskRecord } from './model.ts';
import type { CheckpointStorePort, ExecutionStorePort, TaskStorePort } from './ports.ts';

import {
  CheckpointManager,
  encodeDoneCheckpoint,
  encodePageCheckpoint,
  isDoneCheckpoint,
  parsePageCheckpoint,
} from './checkpoints.ts';

export interface RecoverInterruptedTasksOptions {
  store: TaskStorePort;
  checkpoints?: CheckpointStorePort;
  /** v2 execution store; its checkpoint is preferred when newer than v1. */
  executions?: ExecutionStorePort;
  now?: () => string;
}

export interface RecoverySummary {
  recovered: TaskRecord[];
  /** Tasks that kept a resumable checkpoint. */
  withCheckpoint: string[];
  /** Next page to collect for every recovered task (0 when none was stored). */
  resumePages: Record<string, number>;
}

interface ExecutionRecoveryState {
  currentExecution: ExtensionExecutionRecord | undefined;
  checkpoint: ExecutionCheckpoint | undefined;
}

interface RecoveryPoint {
  pageIndex: number;
  cursor: string | undefined;
  done: boolean;
  updatedAt: string;
  url: string | undefined;
}

function parseDoneCheckpointPage(cursor: string | undefined): number | undefined {
  if (cursor === undefined) {
    return undefined;
  }
  const match = /^page:(\d+):done$/i.exec(cursor.trim());
  if (match === null) {
    return undefined;
  }
  const value = Number.parseInt(match[1] ?? '', 10);
  return Number.isFinite(value) ? value : undefined;
}

function recoveryPointFromExecutionCheckpoint(checkpoint: ExecutionCheckpoint): RecoveryPoint {
  const cursor =
    checkpoint.currentCursor ??
    (checkpoint.currentPage === undefined
      ? undefined
      : encodePageCheckpoint(checkpoint.currentPage));
  const done = isDoneCheckpoint(cursor);
  const pageIndex = done
    ? (checkpoint.currentPage ??
      checkpoint.lastSuccessfulPage ??
      parseDoneCheckpointPage(cursor) ??
      0)
    : (checkpoint.currentPage ?? parsePageCheckpoint(cursor) ?? checkpoint.lastSuccessfulPage ?? 0);
  return {
    pageIndex: Math.max(0, Math.trunc(pageIndex)),
    cursor,
    done,
    updatedAt: checkpoint.updatedAt,
    url: checkpoint.currentUrl,
  };
}

async function readExecutionState(
  executions: ExecutionStorePort,
  task: TaskRecord,
): Promise<ExecutionRecoveryState> {
  const executionId = task.executionId ?? deriveExecutionId(task.taskId, task.attemptId);
  const currentExecution = await executions.get(executionId);
  const currentCheckpoint = checkpointCore(currentExecution?.checkpoint);
  if (currentCheckpoint !== undefined) {
    return { currentExecution, checkpoint: currentCheckpoint };
  }

  let checkpoint: ExecutionCheckpoint | undefined;
  for (const execution of await executions.listByTask(task.taskId)) {
    const candidate = checkpointCore(execution.checkpoint);
    if (candidate === undefined) {
      continue;
    }
    if (
      checkpoint === undefined ||
      compareExecutionCheckpoints(candidate, checkpoint) > 0 ||
      (compareExecutionCheckpoints(candidate, checkpoint) === 0 &&
        candidate.updatedAt > checkpoint.updatedAt)
    ) {
      checkpoint = candidate;
    }
  }
  return { currentExecution, checkpoint };
}

function latestTimestamp(...values: Array<string | undefined>): string {
  let latest = '';
  for (const value of values) {
    if (value !== undefined && value > latest) {
      latest = value;
    }
  }
  return latest;
}

/**
 * Requeues tasks that were running when the browser or extension stopped.
 *
 * MV3 may terminate the background worker at any time, so `running` is only a
 * hint. On startup those tasks are moved back to `accepted`; the scheduler then
 * starts them again from the furthest persisted checkpoint. Repeated runs are
 * idempotent because no task remains `running` after the first pass.
 *
 * When the v2 execution store is wired, its checkpoint is preferred over the
 * legacy v1 checkpoint when newer (or when no legacy checkpoint exists), and
 * the recovered state is mirrored back into both stores for compatibility.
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
    const legacyHadCheckpoint = task.checkpoint !== undefined || record !== undefined;
    let hadCheckpoint = legacyHadCheckpoint;
    let pageIndex =
      resume?.pageIndex ?? parsePageCheckpoint(task.checkpoint) ?? record?.pageIndex ?? 0;
    let checkpoint = resume?.done
      ? encodeDoneCheckpoint(pageIndex)
      : (resume?.cursor ??
        task.checkpoint ??
        record?.cursor ??
        (legacyHadCheckpoint ? encodePageCheckpoint(pageIndex) : undefined));
    let selectedUrl = record?.url;
    let selectedFromExecution = false;
    let executionState: ExecutionRecoveryState | undefined;

    if (options.executions !== undefined) {
      executionState = await readExecutionState(options.executions, task);
      if (executionState.checkpoint !== undefined) {
        const mapped = recoveryPointFromExecutionCheckpoint(executionState.checkpoint);
        const legacyUpdatedAt = latestTimestamp(
          record?.updatedAt,
          task.checkpoint === undefined ? undefined : task.updatedAt,
        );
        const preferExecution =
          !legacyHadCheckpoint ||
          mapped.updatedAt > legacyUpdatedAt ||
          (mapped.updatedAt === legacyUpdatedAt && mapped.pageIndex >= pageIndex);
        if (preferExecution) {
          pageIndex = mapped.pageIndex;
          checkpoint =
            mapped.cursor ??
            (mapped.done ? encodeDoneCheckpoint(pageIndex) : encodePageCheckpoint(pageIndex));
          selectedUrl = mapped.url ?? selectedUrl;
          hadCheckpoint = true;
          selectedFromExecution = true;
        }
      }
    }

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
      const done = isDoneCheckpoint(checkpoint);
      if (done) {
        if (record === undefined || record.cursor !== checkpoint) {
          await manager.commitDone(
            task.taskId,
            pageIndex,
            selectedUrl === undefined ? {} : { url: selectedUrl },
          );
        }
      } else if (
        record === undefined ||
        pageIndex > (recordPage ?? 0) ||
        (selectedFromExecution && record.cursor !== checkpoint)
      ) {
        // Do not rewrite an existing checkpoint unless the selected resume
        // point moved forward (or came from the newer v2 mirror); rewrites
        // could drop a page's pending pagination decision.
        await manager.commitPage(task.taskId, pageIndex, {
          cursor: checkpoint,
          ...(selectedUrl === undefined ? {} : { url: selectedUrl }),
        });
      }
    }

    if (options.executions !== undefined) {
      const executionId = next.executionId ?? deriveExecutionId(task.taskId, task.attemptId);
      const existingExecution = await options.executions.get(executionId);
      const mappedExecution = executionFromTask(next, {
        executionId,
        ...(existingExecution === undefined ? {} : { existing: existingExecution }),
        ...(selectedFromExecution && executionState?.checkpoint !== undefined
          ? { checkpoint: executionState.checkpoint }
          : {}),
      });
      await options.executions.upsert(mappedExecution);
    }
  }

  return { recovered, withCheckpoint, resumePages };
}
