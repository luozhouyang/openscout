import type {
  CollectionTaskEvent,
  ResearchContext,
  ResearchListInput,
  ResearchRun,
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
} from '@openscout/contracts';
import { AppError } from '@openscout/shared';

import type { ResearchRunServicePort } from './research-run-service.ts';
import type { ResearchService } from './research-service.ts';
import { deleteReportFileDetailed } from './report-file.ts';

export const RESEARCH_CONTROL_CHANNELS = [
  'research.pause',
  'research.resume',
  'research.cancel',
  'research.retry',
  'research.rerunStep',
] as const;

export const RESEARCH_IPC_CHANNELS = [
  'research.create',
  'research.collectReviews',
  'research.list',
  'research.get',
  'research.getSummary',
  'research.updateObjective',
  'research.update',
  'research.delete',
  'research.start',
  ...RESEARCH_CONTROL_CHANNELS,
] as const;

export type ResearchIpcChannel = (typeof RESEARCH_IPC_CHANNELS)[number];

export interface ResearchOperationsHandlers {
  create: (input: ResearchTaskInput) => Promise<ResearchTask>;
  collectReviews: (input: { productId: string; listingId: string }) => Promise<ResearchTask>;
  list: (input: ResearchListInput) => Promise<ResearchTask[]>;
  get: (input: {
    id: string;
  }) => Promise<ResearchTask & { steps: ResearchTaskStep[]; events?: CollectionTaskEvent[] }>;
  getSummary: (input: {
    sessionId: string;
  }) => Promise<{ research: ResearchRun; context: ResearchContext } | undefined>;
  updateObjective: (input: {
    sessionId: string;
    objective: string;
  }) => Promise<ResearchRun | undefined>;
  update: (input: { id: string; name: string }) => Promise<ResearchTask>;
  delete: (input: { id: string }) => Promise<{ deleted: boolean }>;
  start: (input: { id: string }) => Promise<ResearchTask>;
}

/** The run-blackboard surface the summary/objective channels need. */
export type ResearchRunReadPort = Pick<
  ResearchRunServicePort,
  'getBySession' | 'getContext' | 'updateObjective'
>;

export interface ResearchDependencies {
  research: ResearchService;
  /** Research run blackboard; omitted deployments report the run channels as unimplemented. */
  runs?: ResearchRunReadPort | undefined;
  /**
   * Real reports root used to safely remove generated report files. Omitted in
   * focused router tests that never touch report files.
   */
  reportsDir?: string | undefined;
}

function requireTask(research: ResearchService, taskId: string) {
  const task = research.get(taskId);
  if (task === undefined) {
    throw new AppError('INVALID_INPUT', `research task not found: ${taskId}`, {
      context: { reason: 'not_found', taskId },
    });
  }
  return task;
}

function requireRuns(runs: ResearchRunReadPort | undefined): ResearchRunReadPort {
  if (runs === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'research run service is not configured');
  }
  return runs;
}

function buildResearchModule({
  research,
  runs,
  reportsDir,
}: ResearchDependencies): ResearchOperationsHandlers {
  return {
    create: async (input) => research.create(input),
    collectReviews: async (input) => research.collectReviews(input),
    list: async (input) => research.list(input),
    get: async (input) => {
      // The router validates against the task row, which has no steps; fold the
      // step records and timeline in here so the detail drawer can render them.
      const task = requireTask(research, input.id);
      const events =
        typeof research.listEvents === 'function'
          ? research.listEvents(task.id)
          : typeof research.events === 'function'
            ? research.events(task.id)
            : undefined;
      return {
        ...task,
        steps: research.steps(task.id),
        ...(events === undefined ? {} : { events }),
      };
    },
    getSummary: async (input) => {
      const run = runs?.getBySession(input.sessionId);
      if (run === undefined) {
        return undefined;
      }
      return { research: run, context: requireRuns(runs).getContext(run.id) };
    },
    updateObjective: async (input) => {
      const service = requireRuns(runs);
      const run = service.getBySession(input.sessionId);
      if (run === undefined) {
        return undefined;
      }
      return service.updateObjective(run.id, input.objective);
    },
    update: async (input) => {
      const updated = research.update(input.id, input.name);
      if (updated === undefined) {
        throw new AppError('INVALID_INPUT', `research task not found: ${input.id}`, {
          context: { reason: 'not_found', taskId: input.id },
        });
      }
      return updated;
    },
    delete: async (input) => {
      // Remove report files before the service deletes the rows, so a failed
      // unlink keeps the task retryable instead of leaving an unreachable
      // file behind. Unsafe/absent paths are skipped by the helper.
      const result = (await research.delete(
        input.id,
        reportsDir === undefined
          ? {}
          : {
              removeReportFiles: async (filePaths) => {
                const statuses = await Promise.all(
                  filePaths.map((filePath) => deleteReportFileDetailed(reportsDir, filePath)),
                );
                if (statuses.includes('failed')) {
                  throw new AppError('INTERNAL_ERROR', 'Report files could not be removed', {
                    context: { reason: 'unlink_failed', taskId: input.id },
                  });
                }
              },
            },
      )) as boolean | { deleted: boolean; reportFilePaths: string[] };

      // The typed service returns a result object; the boolean branch keeps
      // narrow injected services (router tests) working without file cleanup.
      return { deleted: typeof result === 'boolean' ? result : result.deleted };
    },
    start: async (input) => research.start(input.id),
    ...buildResearchControlService(research),
  };
}
/**
 * Lifecycle controls split from `research.ts`.
 *
 * The service owns terminal guards and idempotency: pausing a paused task is a
 * no-op, cancelling a terminal task returns it unchanged, and `rerunStep` only
 * accepts failed/completed steps. IPC handlers stay thin.
 */
export type ResearchControlIpcChannel = (typeof RESEARCH_CONTROL_CHANNELS)[number];

export interface ResearchControlHandlers {
  pause: (input: { id: string }) => Promise<ResearchTask>;
  resume: (input: { id: string }) => Promise<ResearchTask>;
  cancel: (input: { id: string }) => Promise<ResearchTask>;
  retry: (input: { id: string; mode?: 'resume' | 'rerun' | undefined }) => Promise<ResearchTask>;
  rerunStep: (input: { taskId: string; stepId: string }) => Promise<ResearchTaskStep>;
}

function buildResearchControlService(research: ResearchService): ResearchControlHandlers {
  return {
    pause: async (input) => research.pause(input.id),
    resume: async (input) => research.resume(input.id),
    cancel: async (input) => research.cancel(input.id),
    retry: async (input) =>
      input.mode === undefined
        ? research.retry(input.id)
        : research.retry(input.id, { mode: input.mode }),
    rerunStep: async (input) => research.rerunStep(input.taskId, input.stepId),
  };
}

export class ResearchOperationsService {
  private readonly moduleImpl: ResearchOperationsHandlers;
  private readonly controlImpl: ResearchControlHandlers;
  constructor(dependencies: ResearchDependencies) {
    this.moduleImpl = buildResearchModule(dependencies);
    this.controlImpl = buildResearchControlService(dependencies.research);
  }
  create(input: Parameters<(typeof this.moduleImpl)['create']>[0]) {
    return this.moduleImpl.create(input);
  }
  collectReviews(input: Parameters<(typeof this.moduleImpl)['collectReviews']>[0]) {
    return this.moduleImpl.collectReviews(input);
  }
  list(input: Parameters<(typeof this.moduleImpl)['list']>[0]) {
    return this.moduleImpl.list(input);
  }
  get(input: Parameters<(typeof this.moduleImpl)['get']>[0]) {
    return this.moduleImpl.get(input);
  }
  getSummary(input: Parameters<(typeof this.moduleImpl)['getSummary']>[0]) {
    return this.moduleImpl.getSummary(input);
  }
  updateObjective(input: Parameters<(typeof this.moduleImpl)['updateObjective']>[0]) {
    return this.moduleImpl.updateObjective(input);
  }
  update(input: Parameters<(typeof this.moduleImpl)['update']>[0]) {
    return this.moduleImpl.update(input);
  }
  delete(input: Parameters<(typeof this.moduleImpl)['delete']>[0]) {
    return this.moduleImpl.delete(input);
  }
  start(input: Parameters<(typeof this.moduleImpl)['start']>[0]) {
    return this.moduleImpl.start(input);
  }
  pause(input: Parameters<(typeof this.controlImpl)['pause']>[0]) {
    return this.controlImpl.pause(input);
  }
  resume(input: Parameters<(typeof this.controlImpl)['resume']>[0]) {
    return this.controlImpl.resume(input);
  }
  cancel(input: Parameters<(typeof this.controlImpl)['cancel']>[0]) {
    return this.controlImpl.cancel(input);
  }
  retry(input: Parameters<(typeof this.controlImpl)['retry']>[0]) {
    return this.controlImpl.retry(input);
  }
  rerunStep(input: Parameters<(typeof this.controlImpl)['rerunStep']>[0]) {
    return this.controlImpl.rerunStep(input);
  }
}
