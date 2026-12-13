import type { ResearchContext } from '@product-scout/contracts';
import type { ResearchRunServicePort } from '@product-scout/core';
import { AppError } from '@product-scout/shared';

/**
 * A run-service facade bound to one agent session.
 *
 * The agent never passes a session id to a tool, so the composition root wraps
 * the run service per chat session and injects it there. Every create is
 * stamped with that session, which is what makes `research.getSummary` (and
 * the run rail) find the run the agent just opened. Every read or write that
 * names an existing run is checked against that session first: run ids are
 * guessable, so a facade must not hand another session's blackboard to a tool.
 *
 * Delegates are written explicitly: spreading a class instance would copy
 * methods bound to the original instance and silently drop prototype state.
 */
export interface ScopedResearchRuns extends ResearchRunServicePort {
  /** The agent session every run created through this facade belongs to. */
  readonly sessionId: string;
}

/**
 * Optional niche drafts carried alongside discovery opportunities. Taken from
 * the run port so the facade never widens or narrows what the service accepts.
 */
export type PersistNicheDrafts = Parameters<ResearchRunServicePort['persistOpportunities']>[3];

/**
 * Resolves a run through the underlying service and enforces its owner.
 *
 * The core service signals a missing run as `INVALID_INPUT`; the scoped
 * facade maps that to `RESEARCH_NOT_FOUND` so callers can tell "no such run"
 * from a malformed request. A run whose session is defined and differs from
 * this facade's session is refused with `RESEARCH_FORBIDDEN`. A run without a
 * session (created outside a chat) stays accessible to every facade.
 */
function assertOwned(
  runs: ResearchRunServicePort,
  sessionId: string,
  researchId: string,
): ResearchContext {
  let context: ResearchContext;
  try {
    context = runs.getContext(researchId);
  } catch (error) {
    if (error instanceof AppError && error.code === 'INVALID_INPUT') {
      throw new AppError('RESEARCH_NOT_FOUND', `research run not found: ${researchId}`, {
        context: { researchId },
      });
    }
    throw error;
  }

  const runSession = context.research.sessionId;
  if (runSession !== undefined && runSession !== sessionId) {
    throw new AppError(
      'RESEARCH_FORBIDDEN',
      `research run "${researchId}" belongs to another session`,
      { context: { researchId } },
    );
  }
  return context;
}

export function scopeRuns(runs: ResearchRunServicePort, sessionId: string): ScopedResearchRuns {
  return {
    sessionId,
    // Idempotent: a second `start_research` in the same session must reuse the
    // run instead of tripping the service's one-run-per-session guard.
    create: (input) => {
      const existing = runs.getBySession(sessionId);
      if (existing !== undefined) {
        return existing;
      }
      return runs.create({ ...input, sessionId });
    },
    getBySession: (id) => runs.getBySession(id),
    // The ownership check already read the context; return it instead of
    // resolving the same run twice.
    getContext: (researchId) => assertOwned(runs, sessionId, researchId),
    updateObjective: (researchId, objective) => {
      assertOwned(runs, sessionId, researchId);
      return runs.updateObjective(researchId, objective);
    },
    note: (researchId, kind, content, evidenceIds) => {
      assertOwned(runs, sessionId, researchId);
      return runs.note(researchId, kind, content, evidenceIds);
    },
    recordArtifact: (input) => {
      assertOwned(runs, sessionId, input.researchId);
      return runs.recordArtifact(input);
    },
    review: (researchId) => {
      assertOwned(runs, sessionId, researchId);
      return runs.review(researchId);
    },
    finalize: (researchId, options) => {
      assertOwned(runs, sessionId, researchId);
      return runs.finalize(researchId, options);
    },
    persistOpportunities: (
      researchId: string,
      opportunities: readonly unknown[],
      evidenceIds: readonly string[],
      niches?: PersistNicheDrafts,
    ) => {
      assertOwned(runs, sessionId, researchId);
      // Forward verbatim: a niche draft the tool built must reach persistence
      // instead of being dropped by this facade.
      return runs.persistOpportunities(researchId, opportunities, evidenceIds, niches);
    },
    linkTask: (researchId, taskId) => {
      assertOwned(runs, sessionId, researchId);
      return runs.linkTask(researchId, taskId);
    },
    listTaskIds: (researchId) => {
      assertOwned(runs, sessionId, researchId);
      return runs.listTaskIds(researchId);
    },
    saveReport: (input) => {
      assertOwned(runs, sessionId, input.researchId);
      return runs.saveReport(input);
    },
    recordEvent: (input) => {
      assertOwned(runs, sessionId, input.researchId);
      return runs.recordEvent(input);
    },
  };
}
