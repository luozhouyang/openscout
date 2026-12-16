/**
 * True when a tab may be closed for `requestedTaskId`.
 *
 * Cancelling a queued/paused sibling must never close the tab currently owned
 * by another running task. Omitting the task id means "close the active tab"
 * (used when switching ownership).
 */
export function shouldCloseTaskTab(activeTaskId: string | null, requestedTaskId?: string): boolean {
  return requestedTaskId === undefined || activeTaskId === requestedTaskId;
}
