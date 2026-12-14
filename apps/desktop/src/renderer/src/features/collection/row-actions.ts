import type { TaskStatus } from '@product-scout/contracts';

import { invokeIpc } from '../../lib/ipc';

export type TaskAction = 'start' | 'pause' | 'resume' | 'cancel' | 'retry';

export const ACTION_LABEL_KEYS: Record<TaskAction, string> = {
  start: 'collection.tasks.start',
  pause: 'collection.tasks.pause',
  resume: 'collection.tasks.resume',
  cancel: 'collection.tasks.cancel',
  retry: 'collection.tasks.retryHandled',
};

export const ACTION_PENDING_KEYS: Record<TaskAction, string> = {
  start: 'collection.tasks.starting',
  pause: 'collection.tasks.pausing',
  resume: 'collection.tasks.resuming',
  cancel: 'collection.tasks.cancelling',
  retry: 'collection.tasks.retrying',
};

/**
 * Actions the service accepts for a status.
 *
 * `waiting_for_browser` resumes itself when the extension reconnects, so it
 * only offers pause/cancel; `resume` is valid only from `paused`.
 */
export function marketplaceActions(status: TaskStatus): readonly TaskAction[] {
  switch (status) {
    case 'pending':
      return ['start', 'cancel'];
    case 'running':
      return ['pause', 'cancel'];
    case 'waiting_for_browser':
      return ['pause', 'cancel'];
    case 'paused':
      return ['resume', 'cancel'];
    case 'failed':
      return ['retry'];
    default:
      return [];
  }
}

export async function runTaskAction(action: TaskAction, taskId: string): Promise<void> {
  const input = { id: taskId };
  switch (action) {
    case 'start':
      await invokeIpc('research.start', input);
      return;
    case 'pause':
      await invokeIpc('research.pause', input);
      return;
    case 'resume':
      await invokeIpc('research.resume', input);
      return;
    case 'cancel':
      await invokeIpc('research.cancel', input);
      return;
    case 'retry':
      await invokeIpc('research.retry', input);
  }
}
