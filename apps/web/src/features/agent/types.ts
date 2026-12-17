import type { ResearchArtifact } from '@openscout/contracts';
import type { UIMessage } from 'ai';

export type AgentPlanStep = {
  id: string;
  name: string;
  tool: string;
  status?: string;
};

/** Live collection progress streamed as a data part. */
export type AgentCollectionPart = {
  platform: string;
  progress: number;
  pagesDone?: number;
  pagesTotal?: number;
  status?: 'running' | 'paused' | 'completed' | 'failed';
  taskId?: string;
};

export type AgentDataParts = {
  plan: { planId: string; steps: AgentPlanStep[] };
  evidence: { ids: string[]; summary?: string };
  /** Persisted analysis artifact streamed as a data part, when provided. */
  artifact: ResearchArtifact;
  collection: AgentCollectionPart;
};

export type AgentUIMessage = UIMessage<
  { createdAt?: number; model?: string; totalTokens?: number },
  AgentDataParts
>;
