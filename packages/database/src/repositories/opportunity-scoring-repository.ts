import { and, asc, eq } from 'drizzle-orm';

import type { OpportunityDimension } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { opportunityDimensionAssessments } from '../schema/index.ts';
import { nowIso } from './json.ts';

export interface UpsertDimensionAssessmentInput {
  opportunityId: string;
  productId: string;
  dimension: OpportunityDimension;
  score: number;
  confidence?: number | undefined;
  evidenceIds: readonly string[];
  method: string;
  assessedAt: string;
  updatedAt?: string | undefined;
}

export interface OpportunityDimensionAssessmentRecord {
  opportunityId: string;
  productId: string;
  dimension: OpportunityDimension;
  score: number;
  confidence?: number | undefined;
  evidenceIds: string[];
  method: string;
  assessedAt: string;
  updatedAt: string;
}

type AssessmentRow = typeof opportunityDimensionAssessments.$inferSelect;

function parseEvidenceIds(value: string): string[] {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((entry): entry is string => typeof entry === 'string');
  } catch {
    return [];
  }
}

function toRecord(row: AssessmentRow): OpportunityDimensionAssessmentRecord {
  return {
    opportunityId: row.opportunityId,
    productId: row.productId,
    dimension: row.dimension as OpportunityDimension,
    score: row.score,
    confidence: row.confidence ?? undefined,
    evidenceIds: parseEvidenceIds(row.evidenceIdsJson),
    method: row.method,
    assessedAt: row.assessedAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Per-product dimension assessments backing opportunity score recomputation.
 *
 * The primary key is (opportunity_id, product_id, dimension): each product
 * owns at most one current assessment per dimension, and the opportunity-level
 * score is derived by aggregating all linked products.
 */
export class OpportunityScoringRepository {
  constructor(private readonly db: DatabaseClient) {}

  list(opportunityId: string): OpportunityDimensionAssessmentRecord[] {
    return this.db
      .select()
      .from(opportunityDimensionAssessments)
      .where(eq(opportunityDimensionAssessments.opportunityId, opportunityId))
      .orderBy(
        asc(opportunityDimensionAssessments.dimension),
        asc(opportunityDimensionAssessments.productId),
      )
      .all()
      .map(toRecord);
  }

  listByProduct(productId: string): OpportunityDimensionAssessmentRecord[] {
    return this.db
      .select()
      .from(opportunityDimensionAssessments)
      .where(eq(opportunityDimensionAssessments.productId, productId))
      .orderBy(
        asc(opportunityDimensionAssessments.dimension),
        asc(opportunityDimensionAssessments.opportunityId),
      )
      .all()
      .map(toRecord);
  }

  upsert(input: UpsertDimensionAssessmentInput): OpportunityDimensionAssessmentRecord {
    const updatedAt = input.updatedAt ?? nowIso();
    const row = this.db
      .insert(opportunityDimensionAssessments)
      .values({
        opportunityId: input.opportunityId,
        productId: input.productId,
        dimension: input.dimension,
        score: input.score,
        confidence: input.confidence ?? null,
        evidenceIdsJson: JSON.stringify(input.evidenceIds),
        method: input.method,
        assessedAt: input.assessedAt,
        updatedAt,
      })
      .onConflictDoUpdate({
        target: [
          opportunityDimensionAssessments.opportunityId,
          opportunityDimensionAssessments.productId,
          opportunityDimensionAssessments.dimension,
        ],
        set: {
          score: input.score,
          confidence: input.confidence ?? null,
          evidenceIdsJson: JSON.stringify(input.evidenceIds),
          method: input.method,
          assessedAt: input.assessedAt,
          updatedAt,
        },
      })
      .returning()
      .get();

    return toRecord(row);
  }

  delete(opportunityId: string, productId: string, dimension: OpportunityDimension): boolean {
    return (
      this.db
        .delete(opportunityDimensionAssessments)
        .where(
          and(
            eq(opportunityDimensionAssessments.opportunityId, opportunityId),
            eq(opportunityDimensionAssessments.productId, productId),
            eq(opportunityDimensionAssessments.dimension, dimension),
          ),
        )
        .run().changes > 0
    );
  }
}
