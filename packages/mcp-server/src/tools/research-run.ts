import {
  ResearchContextSchema,
  ResearchCriticReportSchema,
  ResearchPublishResultSchema,
  ResearchRunNoteSchema,
  ResearchRunSchema,
  ResearchTaskSchema,
  type ResearchTask,
} from '@openscout/contracts';
import type { ResearchRunServicePort } from '@openscout/core';
import { AppError } from '@openscout/shared';
import { z } from 'zod';

import type { McpServices } from '../services.ts';
import { defineTool, type McpToolDefinition } from '../tool-registry.ts';
import { baseResultSchema, resultSchema, uniqueStrings, unsupported } from './helpers.ts';

const idSchema = z.string().min(1);

/** The optional session stamp a scoped run service exposes (`scopeRuns`). */
type SessionBoundRuns = ResearchRunServicePort & { readonly sessionId?: string | undefined };

/**
 * Resolves a research run for one tool call and enforces its owner (§7).
 *
 * The core service signals a missing run as `INVALID_INPUT`; the tool surface
 * maps that to `RESEARCH_NOT_FOUND` so a caller can tell "no such run" from a
 * malformed request. A run bound to another agent session is refused outright:
 * ids are guessable, and tool output must never leak another session's
 * blackboard.
 */
function requireRunContext(services: McpServices, researchId: string) {
  let context;
  try {
    context = services.runs.getContext(researchId);
  } catch (error) {
    if (error instanceof AppError && error.code === 'INVALID_INPUT') {
      throw new AppError('RESEARCH_NOT_FOUND', `research run not found: ${researchId}`, {
        context: { researchId },
      });
    }
    throw error;
  }

  const owner = (services.runs as SessionBoundRuns).sessionId;
  const runSession = context.research.sessionId;
  if (owner !== undefined && runSession !== undefined && runSession !== owner) {
    throw new AppError(
      'RESEARCH_FORBIDDEN',
      `research run "${researchId}" belongs to another session`,
      { context: { researchId } },
    );
  }
  return context;
}

const researchRunInput = z.object({
  goal: z.string().min(1),
  platforms: z.array(z.string().min(1)).min(1),
  markets: z.array(z.string().min(1)).optional(),
  targetProfitMargin: z.number().min(0).max(1).optional(),
  competitionPreference: z.enum(['low', 'medium', 'high', 'any']).optional(),
  timeRange: z
    .object({ from: z.string().min(1).optional(), to: z.string().min(1).optional() })
    .optional(),
});

/**
 * Task states that still represent a collection in flight.
 *
 * Everything else (`completed`, `partial`, `failed`, `cancelled`) has ended:
 * handing such a task back would report a stale id and drop the new goal.
 */
function isActiveTask(task: ResearchTask): boolean {
  return (
    task.status === 'pending' ||
    task.status === 'running' ||
    task.status === 'waiting_for_browser' ||
    task.status === 'paused'
  );
}

/** Publish refusals carry the blocking findings in the error context. */
function refusalWarnings(error: AppError): string[] {
  const warnings = [`CONTRACT_REFUSED: ${error.message}`];
  const findings = error.context?.['findings'];
  if (!Array.isArray(findings)) {
    return warnings;
  }
  for (const finding of findings) {
    if (finding === null || typeof finding !== 'object') {
      continue;
    }
    const { code, message } = finding as { code?: unknown; message?: unknown };
    if (typeof code !== 'string' || typeof message !== 'string') {
      continue;
    }
    warnings.push(`${code}: ${message}`);
  }
  return warnings;
}

export function researchRunTools(services: McpServices): McpToolDefinition[] {
  return [
    defineTool({
      name: 'start_research',
      description:
        'Open a research run (markets, platforms, constraints), create and start its persisted research task, and link the two. Calling it again on an open run reuses that run and its active task; a task that already ended is replaced with a fresh collection task, and a finalized run is refused. This mutates application state and must be explicitly confirmed.',
      mutates: true,
      input: researchRunInput,
      // An unsupported result carries no ids: a finalized run starts nothing.
      output: z.union([resultSchema({ researchId: idSchema, taskId: idSchema }), baseResultSchema]),
      handler: async (input) => {
        const constraints: Record<string, unknown> = {};
        if (input.targetProfitMargin !== undefined) {
          constraints['targetProfitMargin'] = input.targetProfitMargin;
        }
        if (input.competitionPreference !== undefined) {
          constraints['competitionPreference'] = input.competitionPreference;
        }
        if (input.timeRange !== undefined) {
          constraints['timeRange'] = input.timeRange;
        }
        const run = services.runs.create({
          objective: input.goal,
          platforms: input.platforms,
          markets: input.markets ?? [],
          constraints,
        });
        // A scoped service reuses the session's run, but a finalized run is
        // closed: another collection under it would rewrite a published
        // report's blackboard. Only a new session may collect again.
        if (run.status === 'finalized') {
          return unsupported([
            `research run "${run.id}" is finalized; start a new research session to collect again`,
          ]);
        }
        // A retried call must not dispatch a second collection, but a task that
        // already ended must not be handed back as if it were still working:
        // that would report a stale task id and silently drop the new goal.
        const previousTaskId = services.runs.listTaskIds(run.id).at(-1);
        const previousTask =
          previousTaskId === undefined ? undefined : services.research.get(previousTaskId);
        // An unreadable task is reused rather than duplicated: the link is
        // still the caller's only handle on the run's current collection.
        if (
          previousTaskId !== undefined &&
          (previousTask === undefined || isActiveTask(previousTask))
        ) {
          return {
            status: 'ok' as const,
            warnings: [],
            evidenceIds: [],
            researchId: run.id,
            taskId: previousTaskId,
          };
        }
        // The previous collection ended, so retarget the run before the new
        // task records the goal the caller is actually asking for.
        if (run.objective !== input.goal) {
          services.runs.updateObjective(run.id, input.goal);
        }
        const task = await services.research.create({
          goal: input.goal,
          platforms: input.platforms,
          ...(input.targetProfitMargin === undefined
            ? {}
            : { targetProfitMargin: input.targetProfitMargin }),
          ...(input.competitionPreference === undefined
            ? {}
            : { competitionPreference: input.competitionPreference }),
          ...(input.timeRange === undefined ? {} : { timeRange: input.timeRange }),
        });
        await services.research.start(task.id);
        const linked = services.runs.linkTask(run.id, task.id);
        const warnings: string[] = [];
        if (previousTask !== undefined) {
          warnings.push(
            `previous task "${previousTask.id}" is ${previousTask.status}; started a new collection task "${task.id}"`,
          );
        }
        if (!linked) {
          warnings.push(`research run "${run.id}" was not found; task is unlinked`);
        }
        return {
          status: 'ok' as const,
          warnings,
          evidenceIds: [],
          researchId: run.id,
          taskId: task.id,
        };
      },
    }),

    defineTool({
      name: 'cancel_research',
      description:
        'Cancel the persisted research task linked to a research run. This mutates application state and must be explicitly confirmed.',
      mutates: true,
      input: z.object({ researchId: idSchema }),
      output: resultSchema({ taskId: idSchema.optional(), task: ResearchTaskSchema.optional() }),
      handler: async (input) => {
        requireRunContext(services, input.researchId);
        // Newest task wins: a reused run accumulates tasks over retries, and
        // cancelling an older, already completed one would leave the current
        // collection running.
        const taskId = services.runs.listTaskIds(input.researchId).at(-1);
        if (taskId === undefined) {
          return unsupported([
            `no research task is linked to research run "${input.researchId}"; nothing to cancel`,
          ]);
        }
        const task = await services.research.cancel(taskId);
        return {
          status: 'ok' as const,
          warnings: [],
          evidenceIds: [],
          taskId: task.id,
          task,
        };
      },
    }),

    defineTool({
      name: 'get_research_context',
      description:
        'Read the research blackboard: run, coverage, unknowns, gaps with next tool affordances, artifacts, notes and budget. Call this before planning.',
      mutates: false,
      input: z.object({ researchId: idSchema }),
      output: resultSchema({ ...ResearchContextSchema.shape }),
      handler: (input) => {
        const context = requireRunContext(services, input.researchId);
        return {
          status: 'ok' as const,
          warnings: [],
          evidenceIds: uniqueStrings(context.artifacts.flatMap((artifact) => artifact.evidenceIds)),
          ...context,
        };
      },
    }),

    defineTool({
      name: 'check_research',
      description:
        'Run the research critic over current coverage, artifacts and notes. Error findings block publish until the artifact is refreshed.',
      mutates: false,
      input: z.object({ researchId: idSchema }),
      output: resultSchema({ ...ResearchCriticReportSchema.shape }),
      handler: (input) => {
        const context = requireRunContext(services, input.researchId);
        const report = services.runs.review(input.researchId);
        return {
          status: 'ok' as const,
          warnings: [],
          evidenceIds: uniqueStrings(context.artifacts.flatMap((artifact) => artifact.evidenceIds)),
          ...report,
        };
      },
    }),

    defineTool({
      name: 'note_finding',
      description:
        'Append an objective, hypothesis, finding, constraint or decision to the research blackboard. An objective also becomes the run objective. This is an automatic run-class tool: it records notes only and never changes external state.',
      mutates: false,
      input: z.object({
        researchId: idSchema,
        kind: z.enum(['objective', 'hypothesis', 'finding', 'constraint', 'decision']),
        content: z.string().min(1),
        evidenceIds: z.array(idSchema).optional(),
      }),
      output: resultSchema({
        note: ResearchRunNoteSchema.optional(),
        research: ResearchRunSchema.optional(),
      }),
      handler: (input) => {
        requireRunContext(services, input.researchId);

        if (input.kind === 'objective') {
          // `updateObjective` writes the objective note itself and overwrites
          // the run row; read the note back so the tool result still carries
          // the blackboard shape the model expects.
          const research = services.runs.updateObjective(input.researchId, input.content);
          const note = services.runs.getContext(input.researchId).notes.at(-1);
          return {
            status: 'ok' as const,
            warnings: [],
            evidenceIds: note === undefined ? [] : uniqueStrings(note.evidenceIds),
            ...(note === undefined ? {} : { note }),
            ...(research === undefined ? {} : { research }),
          };
        }

        const note = services.runs.note(
          input.researchId,
          input.kind,
          input.content,
          input.evidenceIds ?? [],
        );
        return {
          status: 'ok' as const,
          warnings: [],
          evidenceIds: uniqueStrings(note.evidenceIds),
          note,
        };
      },
    }),

    defineTool({
      name: 'finalize_research',
      description:
        'Publish the research report. Returns the raw publish result (status, report, confidence, unknowns, next data and findings) so the loop can stop on a successful publish; a contract refusal returns status "unsupported" with the blocking findings.',
      mutates: false,
      input: z.object({
        researchId: idSchema,
        allowInconclusive: z.boolean().optional(),
      }),
      output: z.union([ResearchPublishResultSchema, baseResultSchema]),
      handler: async (input) => {
        requireRunContext(services, input.researchId);
        try {
          return await services.runs.finalize(input.researchId, {
            allowInconclusive: input.allowInconclusive ?? false,
          });
        } catch (error) {
          if (error instanceof AppError && error.code === 'CONTRACT_REFUSED') {
            return unsupported(refusalWarnings(error));
          }
          throw error;
        }
      },
    }),
  ];
}
