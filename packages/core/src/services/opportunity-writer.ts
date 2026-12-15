import type { Keyword, Opportunity, OpportunityDimension } from '@product-scout/contracts';
import type {
  AddOpportunityEvidenceInput,
  AppendOpportunityScoreInput,
  OpportunityScoreRecord,
  UpsertNicheInput,
  UpsertOpportunityInput,
} from '@product-scout/database';
import { newId } from '@product-scout/shared';

import type { OpportunityWriterPort } from './research-run-service.ts';

export type {
  AddOpportunityEvidenceInput,
  AppendOpportunityScoreInput,
  UpsertOpportunityInput,
} from '@product-scout/database';

/** Write surface the discovery persistence adapter needs from the repository. */
export interface OpportunityWriteRepositoryPort {
  upsert(input: UpsertOpportunityInput): Opportunity;
  saveScore(input: AppendOpportunityScoreInput): OpportunityScoreRecord;
  addEvidence(input: AddOpportunityEvidenceInput): void;
}

/** Write surface needed to persist a discovered niche and its memberships. */
export interface NicheWriteRepositoryPort {
  upsert(input: UpsertNicheInput): unknown;
  replaceKeywords(nicheId: string, keywordIds: readonly string[]): void;
  replaceListings(nicheId: string, listingIds: readonly string[]): void;
}

/** Write surface needed to resolve keyword terms to persisted keyword ids. */
export interface KeywordWriteRepositoryPort {
  ensureKeyword(term: string, marketId?: string): Keyword;
}

/**
 * Optional repositories for the niche side of discovery output. Omitting them
 * keeps opportunity-only persistence working (trimmed deployments, tests).
 */
export interface OpportunityWriterExtras {
  niches?: NicheWriteRepositoryPort | undefined;
  keywords?: KeywordWriteRepositoryPort | undefined;
}

/** Repositories the shared persistence routine writes through. */
export interface OpportunityPersistencePorts {
  opportunities: OpportunityWriteRepositoryPort;
  niches?: NicheWriteRepositoryPort | undefined;
  keywords?: KeywordWriteRepositoryPort | undefined;
}

export interface PersistOpportunitiesInput {
  markets: readonly string[];
  platforms: readonly string[];
  opportunities: readonly unknown[];
  evidenceIds: readonly string[];
  niches?: readonly unknown[] | undefined;
}

/**
 * Mapped discovery niche. Keywords are scoped to each market: a draft with no
 * known market stores them globally rather than guessing one.
 */
export interface PersistNicheDraft {
  id: string;
  name: string;
  description?: string | undefined;
  marketIds: readonly string[];
  keywords: readonly string[];
  listingIds: readonly string[];
}

export interface PersistOpportunityScoreDraft {
  dimension: OpportunityDimension;
  score: number;
  weight?: number | undefined;
  confidence?: number | undefined;
  explanation?: string | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface PersistOpportunityEvidenceDraft {
  evidenceId: string;
  dimension: OpportunityDimension;
  weight?: number | undefined;
}

/**
 * Mapped discovery output. The tool maps its own analysis into this shape and
 * the adapter below is the only code that touches the opportunity repository.
 */
export interface PersistOpportunityDraft {
  id: string;
  nicheId?: string | undefined;
  name: string;
  description?: string | undefined;
  /** Defaults to the run's markets when the tool cannot know them. */
  targetMarkets?: readonly string[] | undefined;
  /** Defaults to the run's platforms when the tool cannot know them. */
  platforms?: readonly string[] | undefined;
  status?: string | undefined;
  score?: number | undefined;
  confidence?: number | undefined;
  scores?: readonly PersistOpportunityScoreDraft[] | undefined;
  evidence?: readonly PersistOpportunityEvidenceDraft[] | undefined;
}

/** Opportunity scores are 0–100; inputs outside the range are clamped. */
function clampScore(score: number): number {
  return Math.min(100, Math.max(0, Math.round(score)));
}

function isDraft(value: unknown): value is PersistOpportunityDraft {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return (
    typeof record['id'] === 'string' &&
    record['id'].length > 0 &&
    typeof record['name'] === 'string' &&
    record['name'].length > 0
  );
}

function isScoreDraft(value: unknown): value is PersistOpportunityScoreDraft {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['dimension'] === 'string' && typeof record['score'] === 'number';
}

function isEvidenceDraft(value: unknown): value is PersistOpportunityEvidenceDraft {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['evidenceId'] === 'string' && typeof record['dimension'] === 'string';
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/** Tolerates malformed arrays from untyped tool output by dropping non-strings. */
function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter(isNonEmptyString) : [];
}

function toNicheDraft(value: unknown): PersistNicheDraft | undefined {
  if (value === null || typeof value !== 'object') {
    return undefined;
  }
  const record = value as Record<string, unknown>;
  const id = record['id'];
  const name = record['name'];
  if (!isNonEmptyString(id) || !isNonEmptyString(name)) {
    return undefined;
  }
  const description = record['description'];
  return {
    id,
    name,
    ...(isNonEmptyString(description) ? { description } : {}),
    marketIds: stringArray(record['marketIds']),
    keywords: stringArray(record['keywords']),
    listingIds: stringArray(record['listingIds']),
  };
}

/**
 * Persists each niche, its keyword cohort (one keyword row per market) and its
 * observed listing membership. Without both optional repositories there is
 * nowhere to write, so the section stays skipped.
 */
function persistNiches(
  drafts: readonly unknown[] | undefined,
  extras: Pick<OpportunityPersistencePorts, 'niches' | 'keywords'>,
): void {
  const niches = extras.niches;
  const keywords = extras.keywords;
  if (drafts === undefined || niches === undefined || keywords === undefined) {
    return;
  }

  for (const raw of drafts) {
    const niche = toNicheDraft(raw);
    if (niche === undefined) {
      continue;
    }
    // No known market is its own global scope; it must not borrow a market.
    const marketScopes: (string | undefined)[] =
      niche.marketIds.length > 0 ? [...niche.marketIds] : [undefined];
    const keywordIds: string[] = [];
    for (const marketId of marketScopes) {
      for (const term of niche.keywords) {
        keywordIds.push(keywords.ensureKeyword(term, marketId).id);
      }
    }

    const marketId = niche.marketIds[0];
    niches.upsert({
      id: niche.id,
      name: niche.name,
      ...(marketId === undefined ? {} : { marketId }),
      ...(niche.description === undefined ? {} : { description: niche.description }),
    });
    niches.replaceKeywords(niche.id, keywordIds);
    niches.replaceListings(niche.id, [...niche.listingIds]);
  }
}

/**
 * Persists mapped discovery output to the append-only opportunity tables.
 *
 * Candidates are upserted by their caller-provided id. Only an explicit
 * `score` writes a total score, and only explicit `scores` / `evidence`
 * write dimension rows and evidence links; `confidence` never becomes a score.
 * Niche drafts are persisted first so an opportunity points at an existing niche.
 */
export function persistOpportunityDrafts(
  ports: OpportunityPersistencePorts,
  input: PersistOpportunitiesInput,
): void {
  persistNiches(input.niches, ports);

  for (const raw of input.opportunities) {
    if (!isDraft(raw)) continue;
    const draft = raw;
    const opportunityScore = draft.score !== undefined ? clampScore(draft.score) : undefined;
    ports.opportunities.upsert({
      id: draft.id,
      ...(draft.nicheId === undefined ? {} : { nicheId: draft.nicheId }),
      name: draft.name,
      ...(draft.description === undefined ? {} : { description: draft.description }),
      targetMarkets: [...(draft.targetMarkets ?? input.markets)],
      platforms: [...(draft.platforms ?? input.platforms)],
      status: draft.status ?? 'candidate',
      ...(opportunityScore === undefined ? {} : { score: opportunityScore }),
      ...(draft.confidence === undefined ? {} : { confidence: draft.confidence }),
    });

    const explicitScores = Array.isArray(draft.scores) ? draft.scores.filter(isScoreDraft) : [];
    for (const score of explicitScores) {
      ports.opportunities.saveScore({
        id: newId(),
        opportunityId: draft.id,
        dimension: score.dimension,
        score: clampScore(score.score),
        ...(score.weight === undefined ? {} : { weight: score.weight }),
        ...(score.confidence === undefined ? {} : { confidence: score.confidence }),
        ...(score.explanation === undefined ? {} : { explanation: score.explanation }),
        evidenceIds: [...(score.evidenceIds ?? [])],
      });
    }

    const explicitEvidence = Array.isArray(draft.evidence)
      ? draft.evidence.filter(isEvidenceDraft)
      : [];
    for (const link of explicitEvidence) {
      ports.opportunities.addEvidence({
        opportunityId: draft.id,
        evidenceId: link.evidenceId,
        dimension: link.dimension,
        ...(link.weight === undefined ? {} : { weight: link.weight }),
      });
    }
  }
}

/** Adapts mapped discovery output to the append-only opportunity tables. */
export function createOpportunityWriter(
  repository: OpportunityWriteRepositoryPort,
  extras: OpportunityWriterExtras = {},
): OpportunityWriterPort {
  return {
    persistOpportunities({ markets, platforms, opportunities, evidenceIds, niches }) {
      persistOpportunityDrafts(
        { opportunities: repository, ...extras },
        { markets, platforms, opportunities, evidenceIds, niches },
      );
    },
  };
}
