import type { TaskRecord } from '../../host/storage/db.ts';

export type TerminalTaskRecord = TaskRecord & { status: 'completed' | 'failed' };

/**
 * Tasks whose terminal envelope may need replaying after a worker restart.
 *
 * `cancelled` is excluded: cancellation is a desktop-initiated intent and has
 * no terminal envelope. Chunks are replayed separately by the background.
 */
export function terminalEnvelopeTasks(tasks: readonly TaskRecord[]): TerminalTaskRecord[] {
  return tasks.filter(
    (task): task is TerminalTaskRecord =>
      task.kind !== 'quick' &&
      task.kind !== 'session' &&
      (task.status === 'completed' || task.status === 'failed'),
  );
}
