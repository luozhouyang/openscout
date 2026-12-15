import { and, asc, desc, eq, gte } from 'drizzle-orm';

import type {
  Opportunity,
  OpportunityDimension,
  OpportunityEvidence,
} from '@product-scout/contracts';

import { newId } from '@product-scout/shared';

import type { DatabaseClient } from '../client.ts';
import { opportunities, opportunityEvidence, opportunityScores } from '../schema/index.ts';
import { nowIso, parseJson } from './json.ts';

export type UpsertOpportunityInput = Omit<Opportunity, 'createdAt'> & {
  createdAt?: string | undefined;
};

export interface OpportunityListQuery {
  nicheId?: string | undefined;
  status?: string | undefined;
  /** Inclusive lower bound on the denormalized total score; null scores are excluded. */
  minScore?: number | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

export interface AppendOpportunityScoreInput {
  id: string;
  opportunityId: string;
  dimension: OpportunityDimension;
  score: number;
  weight?: number | undefined;
  confidence?: number | undefined;
  explanation?: string | undefined;
  evidenceIds?: string[] | undefined;
  createdAt?: string | undefined;
}

export interface ReplaceScoreDraft {
  dimension: OpportunityDimension;
  score: number;
  weight?: number | undefined;
  confidence?: number | undefined;
  explanation?: string | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface ReplaceScoreSnapshotInput {
  score?: number | undefined;
  drafts: readonly ReplaceScoreDraft[];
}

export interface ReplaceScoreSnapshotResult {
  changed: boolean;
}

export interface AddOpportunityEvidenceInput {
  opportunityId: string;
  evidenceId: string;
  dimension: OpportunityDimension;
  weight?: number | undefined;
}

export interface OpportunityScoreRecord {
  id: string;
  opportunityId: string;
  dimension: OpportunityDimension;
  score: number;
  weight: number;
  confidence?: number | undefined;
  explanation?: string | undefined;
  evidenceIds: string[];
  createdAt: string;
}

type OpportunityRow = typeof opportunities.$inferSelect;
type OpportunityScoreRow = typeof opportunityScores.$inferSelect;
type OpportunityEvidenceRow = typeof opportunityEvidence.$inferSelect;

interface RawOpportunityScoreRow {
  id: string;
  opportunity_id: string;
  dimension: string;
  score: number;
  weight: number;
  confidence: number | null;
  explanation: string | null;
  evidence_ids_json: string;
  created_at: string;
}

function normalizedEvidenceKey(ids: readonly string[] | undefined): string {
  return [...new Set((ids ?? []).map((id) => id.trim()).filter((id) => id.length > 0))]
    .sort()
    .join('\u0000');
}

export class OpportunityRepository {
  constructor(
    private readonly db: DatabaseClient,
    private readonly createId: () => string = newId,
  ) {}

  upsert(input: UpsertOpportunityInput): Opportunity {
    const row = this.db
      .insert(opportunities)
      .values({
        id: input.id,
        nicheId: input.nicheId ?? null,
        name: input.name,
        description: input.description ?? null,
        targetMarketsJson: JSON.stringify(input.targetMarkets),
        platformsJson: JSON.stringify(input.platforms),
        status: input.status,
        score: input.score ?? null,
        confidence: input.confidence ?? null,
        createdAt: input.createdAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: opportunities.id,
        set: {
          nicheId: input.nicheId ?? null,
          name: input.name,
          description: input.description ?? null,
          targetMarketsJson: JSON.stringify(input.targetMarkets),
          platformsJson: JSON.stringify(input.platforms),
          status: input.status,
          score: input.score ?? null,
          confidence: input.confidence ?? null,
        },
      })
      .returning()
      .get();

    return toOpportunity(row);
  }

  findById(id: string): Opportunity | undefined {
    const row = this.db.select().from(opportunities).where(eq(opportunities.id, id)).get();
    return row ? toOpportunity(row) : undefined;
  }

  listByStatus(status: string, limit = 50): Opportunity[] {
    return this.db
      .select()
      .from(opportunities)
      .where(eq(opportunities.status, status))
      .orderBy(desc(opportunities.score))
      .limit(limit)
      .all()
      .map(toOpportunity);
  }

  listByNiche(nicheId: string): Opportunity[] {
    return this.db
      .select()
      .from(opportunities)
      .where(eq(opportunities.nicheId, nicheId))
      .orderBy(desc(opportunities.score))
      .all()
      .map(toOpportunity);
  }

  /**
   * Filtered, deterministically ordered opportunities.
   *
   * Ordering is total score descending (null scores last), then newest first,
   * then id ascending. `limit`/`offset` page over the filtered rows, so
   * `limit` always counts matches rather than pre-filter rows.
   */
  list(query: OpportunityListQuery = {}): Opportunity[] {
    const conditions = [];
    if (query.nicheId !== undefined) {
      conditions.push(eq(opportunities.nicheId, query.nicheId));
    }
    if (query.status !== undefined) {
      conditions.push(eq(opportunities.status, query.status));
    }
    if (query.minScore !== undefined) {
      conditions.push(gte(opportunities.score, query.minScore));
    }

    let statement = this.db.select().from(opportunities).$dynamic();
    if (conditions.length > 0) {
      statement = statement.where(and(...conditions));
    }
    statement = statement.orderBy(
      desc(opportunities.score),
      desc(opportunities.createdAt),
      asc(opportunities.id),
    );
    if (query.limit !== undefined) {
      statement = statement.limit(query.limit);
    } else if (query.offset !== undefined) {
      // SQLite requires LIMIT before OFFSET; this is an effectively unbounded page.
      statement = statement.limit(Number.MAX_SAFE_INTEGER);
    }
    if (query.offset !== undefined) {
      statement = statement.offset(query.offset);
    }

    return statement.all().map(toOpportunity);
  }

  /** Append a score snapshot. Existing snapshots for the dimension are kept. */
  saveScore(input: AppendOpportunityScoreInput): OpportunityScoreRecord {
    const row = this.db
      .insert(opportunityScores)
      .values({
        id: input.id,
        opportunityId: input.opportunityId,
        dimension: input.dimension,
        score: input.score,
        weight: input.weight ?? 1,
        confidence: input.confidence ?? null,
        explanation: input.explanation ?? null,
        evidenceIdsJson: JSON.stringify(input.evidenceIds ?? []),
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toScore(row);
  }

  /** Full score history for an opportunity, oldest first. */
  listScores(opportunityId: string): OpportunityScoreRecord[] {
    return this.db
      .select()
      .from(opportunityScores)
      .where(eq(opportunityScores.opportunityId, opportunityId))
      .orderBy(asc(opportunityScores.createdAt), asc(opportunityScores.id))
      .all()
      .map(toScore);
  }

  /** Newest snapshot per scoring dimension. */
  getLatestScores(opportunityId: string): OpportunityScoreRecord[] {
    const rows = this.db.$client
      .prepare(
        `SELECT id,
                opportunity_id,
                dimension,
                score,
                weight,
                confidence,
                explanation,
                evidence_ids_json,
                created_at
           FROM (
             SELECT *,
                    ROW_NUMBER() OVER (
                      PARTITION BY dimension
                      ORDER BY created_at DESC, rowid DESC
                    ) AS rn
               FROM opportunity_scores
              WHERE opportunity_id = ?
           )
          WHERE rn = 1
          ORDER BY dimension`,
      )
      .all(opportunityId) as RawOpportunityScoreRow[];

    return rows.map(toRawScore);
  }

  /**
   * Replaces the current score snapshot for one opportunity and syncs the
   * denormalized `opportunities.score` in a single transaction.
   *
   * Identical snapshots (same dimensions, scores, evidence sets and total
   * score) are a no-op so repeated recomputation never appends duplicate rows.
   */
  replaceScoreSnapshot(
    opportunityId: string,
    input: ReplaceScoreSnapshotInput,
    now: string = nowIso(),
  ): ReplaceScoreSnapshotResult {
    return this.db.transaction((tx) => {
      const existingRows = tx
        .select()
        .from(opportunityScores)
        .where(eq(opportunityScores.opportunityId, opportunityId))
        .all();
      const latestByDimension = new Map<OpportunityDimension, OpportunityScoreRecord>();
      for (const row of existingRows) {
        const record = toScore(row);
        const current = latestByDimension.get(record.dimension);
        if (
          current === undefined ||
          record.createdAt > current.createdAt ||
          (record.createdAt === current.createdAt && record.id >= current.id)
        ) {
          latestByDimension.set(record.dimension, record);
        }
      }

      const draftByDimension = new Map<OpportunityDimension, ReplaceScoreDraft>();
      for (const draft of input.drafts) {
        draftByDimension.set(draft.dimension, draft);
      }

      const existingOpportunity = tx
        .select()
        .from(opportunities)
        .where(eq(opportunities.id, opportunityId))
        .get();
      const existingScore = existingOpportunity?.score ?? undefined;

      const sameDimensions =
        existingRows.length === latestByDimension.size &&
        existingRows.length === draftByDimension.size;
      let same = sameDimensions && existingScore === input.score;
      if (same) {
        for (const [dimension, draft] of draftByDimension) {
          const current = latestByDimension.get(dimension);
          if (current === undefined || current.score !== draft.score) {
            same = false;
            break;
          }
          if (
            normalizedEvidenceKey(current.evidenceIds) !== normalizedEvidenceKey(draft.evidenceIds)
          ) {
            same = false;
            break;
          }
        }
      }
      if (same) {
        return { changed: false };
      }

      tx.delete(opportunityScores).where(eq(opportunityScores.opportunityId, opportunityId)).run();
      for (const draft of input.drafts) {
        tx.insert(opportunityScores)
          .values({
            id: this.createId(),
            opportunityId,
            dimension: draft.dimension,
            score: draft.score,
            weight: draft.weight ?? 1,
            confidence: draft.confidence ?? null,
            explanation: draft.explanation ?? null,
            evidenceIdsJson: JSON.stringify(draft.evidenceIds ?? []),
            createdAt: now,
          })
          .run();
      }
      tx.update(opportunities)
        .set({ score: input.score ?? null })
        .where(eq(opportunities.id, opportunityId))
        .run();
      return { changed: true };
    });
  }

  addEvidence(input: AddOpportunityEvidenceInput): void {
    this.db
      .insert(opportunityEvidence)
      .values({
        opportunityId: input.opportunityId,
        evidenceId: input.evidenceId,
        dimension: input.dimension,
        weight: input.weight ?? 1,
      })
      .onConflictDoNothing()
      .run();
  }

  listEvidence(opportunityId: string): OpportunityEvidence[] {
    return this.db
      .select()
      .from(opportunityEvidence)
      .where(eq(opportunityEvidence.opportunityId, opportunityId))
      .all()
      .map(toOpportunityEvidence);
  }

  findEvidence(
    opportunityId: string,
    evidenceId: string,
    dimension: OpportunityDimension,
  ): OpportunityEvidence | undefined {
    const row = this.db
      .select()
      .from(opportunityEvidence)
      .where(
        and(
          eq(opportunityEvidence.opportunityId, opportunityId),
          eq(opportunityEvidence.evidenceId, evidenceId),
          eq(opportunityEvidence.dimension, dimension),
        ),
      )
      .get();
    return row ? toOpportunityEvidence(row) : undefined;
  }
}

function toOpportunity(row: OpportunityRow): Opportunity {
  return {
    id: row.id,
    nicheId: row.nicheId ?? undefined,
    name: row.name,
    description: row.description ?? undefined,
    targetMarkets: parseJson<string[]>(row.targetMarketsJson, []),
    platforms: parseJson<string[]>(row.platformsJson, []),
    status: row.status,
    score: row.score ?? undefined,
    confidence: row.confidence ?? undefined,
    createdAt: row.createdAt,
  };
}

function toScore(row: OpportunityScoreRow): OpportunityScoreRecord {
  return {
    id: row.id,
    opportunityId: row.opportunityId,
    dimension: row.dimension as OpportunityDimension,
    score: row.score,
    weight: row.weight,
    confidence: row.confidence ?? undefined,
    explanation: row.explanation ?? undefined,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
    createdAt: row.createdAt,
  };
}

function toRawScore(row: RawOpportunityScoreRow): OpportunityScoreRecord {
  return {
    id: row.id,
    opportunityId: row.opportunity_id,
    dimension: row.dimension as OpportunityDimension,
    score: row.score,
    weight: row.weight,
    confidence: row.confidence ?? undefined,
    explanation: row.explanation ?? undefined,
    evidenceIds: parseJson<string[]>(row.evidence_ids_json, []),
    createdAt: row.created_at,
  };
}

function toOpportunityEvidence(row: OpportunityEvidenceRow): OpportunityEvidence {
  return {
    opportunityId: row.opportunityId,
    evidenceId: row.evidenceId,
    dimension: row.dimension as OpportunityDimension,
    weight: row.weight,
  };
}
