import { TaskDispatcher, type TaskDispatcherOptions } from './dispatcher.ts';
import {
  createSocialTaskDispatcher,
  type SocialTaskDispatcher,
  type SocialTaskDispatcherOptions,
} from './social-dispatcher.ts';

export interface TaskEngineOptions {
  collection: TaskDispatcherOptions;
  social: SocialTaskDispatcherOptions;
}

/**
 * Single task engine entrypoint used by the background worker.
 *
 * Collection tasks run through the page/checkpoint queue inherited from
 * `TaskDispatcher`; social capture tasks share the same `TaskRecord` model,
 * ports and error classification through `social`. Both flows persist and
 * report through one task object shape, so callers inspect, cancel and route
 * tab events through a single engine instance.
 */
export class TaskEngine extends TaskDispatcher {
  readonly social: SocialTaskDispatcher;

  constructor(options: TaskEngineOptions) {
    super(options.collection);
    this.social = createSocialTaskDispatcher(options.social);
  }

  /** Routes a closed tab to the capture flow and returns whether it owned it. */
  handleTabClosed(tabId: number): void {
    this.social.handleTabClosed(tabId);
  }

  /** Cancels a task in whichever task flow currently owns its id. */
  async cancelTask(taskId: string): Promise<boolean> {
    if (this.social.status(taskId) !== undefined) {
      await this.social.cancel(taskId);
      return true;
    }
    const cancelled = await this.cancel(taskId);
    return cancelled !== undefined;
  }
}

export function createTaskEngine(options: TaskEngineOptions): TaskEngine {
  return new TaskEngine(options);
}
