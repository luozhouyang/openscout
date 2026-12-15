import type { TaskStatus } from '@product-scout/contracts';

import { invokeIpc } from '../../lib/ipc';

export type TaskAction = 'start' | 'pause' | 'resume' | 'cancel' | 'retry' | 'rerun' | 'continue';

export const ACTION_LABEL_KEYS: Record<TaskAction, string> = {
  start: 'collection.tasks.start',
  pause: 'collection.tasks.pause',
  resume: 'collection.tasks.resume',
  cancel: 'collection.tasks.cancel',
  retry: 'collection.tasks.retryNow',
  rerun: 'collection.tasks.rerunFromStart',
  continue: 'collection.tasks.continueAfterBlocked',
};

export const ACTION_PENDING_KEYS: Record<TaskAction, string> = {
  start: 'collection.tasks.starting',
  pause: 'collection.tasks.pausing',
  resume: 'collection.tasks.resuming',
  cancel: 'collection.tasks.cancelling',
  retry: 'collection.tasks.retrying',
  rerun: 'collection.tasks.rerunning',
  continue: 'collection.tasks.continuing',
};

/**
 * Actions the service accepts for a status.
 *
 * `retry` and `continue` resume from the extension checkpoint through
 * `research.retry({ mode: 'resume' })`; `rerun` is the explicit full restart
 * that purges prior chunks. Completed/cancelled tasks offer no action; a
 * partial task still exposes retry for its failed sibling platform.
 */
export function marketplaceActions(status: TaskStatus): readonly TaskAction[] {
  switch (status) {
    case 'pending':
      return ['start', 'cancel'];
    case 'running':
      return ['pause', 'cancel'];
    case 'waiting_for_browser':
      return ['retry', 'pause', 'cancel'];
    case 'retry_scheduled':
      return ['retry', 'cancel'];
    case 'blocked':
      return ['continue', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'partial':
      return ['retry', 'rerun'];
    case 'failed':
      return ['retry', 'rerun', 'cancel'];
    default:
      return [];
  }
}

export async function runTaskAction(action: TaskAction, taskId: string): Promise<void> {
  switch (action) {
    case 'start':
      await invokeIpc('research.start', { id: taskId });
      return;
    case 'pause':
      await invokeIpc('research.pause', { id: taskId });
      return;
    case 'resume':
      await invokeIpc('research.resume', { id: taskId });
      return;
    case 'cancel':
      await invokeIpc('research.cancel', { id: taskId });
      return;
    case 'retry':
    case 'continue':
      await invokeIpc('research.retry', { id: taskId, mode: 'resume' });
      return;
    case 'rerun':
      await invokeIpc('research.retry', { id: taskId, mode: 'rerun' });
      return;
  }
}
