import type { ResearchRunServicePort, ResearchService } from '@product-scout/core';
import type { IpcInput, IpcOutput } from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

import { deleteReportFileDetailed } from '../../services/report-file.ts';
import { RESEARCH_CONTROL_CHANNELS, createResearchControlIpcHandlers } from './research-controls';

/**
 * `research.*` IPC handlers.
 *
 * The router (Task 1.2) owns channel registration, input/output validation and
 * error normalization. This module returns contract-typed implementations that
 * the router wraps with `fromMap`/`createIpcHandler`; it deliberately does not
 * import the router to avoid a circular dependency.
 */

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

export type ResearchIpcHandlers = {
  [K in ResearchIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/** The run-blackboard surface the summary/objective channels need. */
export type ResearchRunReadPort = Pick<
  ResearchRunServicePort,
  'getBySession' | 'getContext' | 'updateObjective'
>;

export interface ResearchIpcDependencies {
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

export function createResearchIpcHandlers({
  research,
  runs,
  reportsDir,
}: ResearchIpcDependencies): ResearchIpcHandlers {
  return {
    'research.create': async (input) => research.create(input),
    'research.collectReviews': async (input) => research.collectReviews(input),
    'research.list': async (input) => research.list(input),
    'research.get': async (input) => {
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
    'research.getSummary': async (input) => {
      const run = runs?.getBySession(input.sessionId);
      if (run === undefined) {
        return undefined;
      }
      return { research: run, context: requireRuns(runs).getContext(run.id) };
    },
    'research.updateObjective': async (input) => {
      const service = requireRuns(runs);
      const run = service.getBySession(input.sessionId);
      if (run === undefined) {
        return undefined;
      }
      return service.updateObjective(run.id, input.objective);
    },
    'research.update': async (input) => {
      const updated = research.update(input.id, input.name);
      if (updated === undefined) {
        throw new AppError('INVALID_INPUT', `research task not found: ${input.id}`, {
          context: { reason: 'not_found', taskId: input.id },
        });
      }
      return updated;
    },
    'research.delete': async (input) => {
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
    'research.start': async (input) => research.start(input.id),
    ...createResearchControlIpcHandlers(research),
  };
}
