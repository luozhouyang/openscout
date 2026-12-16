import type { EventBus, ResearchRunServicePort } from '@openscout/core';
import type { ResearchRun } from '@openscout/contracts';

/**
 * Adds `research.run.updated` broadcasts to a research run service.
 *
 * The core service has no renderer dependency, so the desktop composition root
 * decorates it once and injects the same instance into the MCP tools and the
 * IPC handlers. Every mutation the agent or the user can trigger through those
 * surfaces publishes the current run row.
 */
export function withResearchRunEvents(
  service: ResearchRunServicePort,
  events: EventBus,
): ResearchRunServicePort {
  const publish = (run: ResearchRun | undefined): void => {
    if (run !== undefined) {
      events.emit('research.run.updated', run);
    }
  };
  const publishById = (researchId: string): void => {
    publish(service.getContext(researchId).research);
  };

  return {
    create: (input) => {
      const run = service.create(input);
      publish(run);
      return run;
    },
    getBySession: (sessionId) => service.getBySession(sessionId),
    getContext: (researchId) => service.getContext(researchId),
    updateObjective: (researchId, objective) => {
      const run = service.updateObjective(researchId, objective);
      publish(run);
      return run;
    },
    note: (researchId, kind, noteContent, evidenceIds) => {
      const note =
        evidenceIds === undefined
          ? service.note(researchId, kind, noteContent)
          : service.note(researchId, kind, noteContent, evidenceIds);
      publishById(researchId);
      return note;
    },
    recordArtifact: (input) => {
      const artifact = service.recordArtifact(input);
      publishById(input.researchId);
      return artifact;
    },
    review: (researchId) => service.review(researchId),
    finalize: async (researchId, options) => {
      const result = await service.finalize(researchId, options);
      publishById(researchId);
      return result;
    },
    persistOpportunities: (researchId, opportunities, evidenceIds) =>
      service.persistOpportunities(researchId, opportunities, evidenceIds),
    linkTask: (researchId, taskId) => service.linkTask(researchId, taskId),
    listTaskIds: (researchId) => service.listTaskIds(researchId),
    saveReport: (input) => service.saveReport(input),
    recordEvent: (input) => service.recordEvent(input),
  };
}
