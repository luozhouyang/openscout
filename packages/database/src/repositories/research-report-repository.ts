import type { ReportFormat, ResearchReport } from '@product-scout/contracts';
import { and, desc, eq, sql } from 'drizzle-orm';

import type { DatabaseClient } from '../client.ts';
import { researchReports } from '../schema/index.ts';
import { nowIso, parseJson } from './json.ts';

/** Well-known task job kind for marketplace collection/research tasks. */
export const RESEARCH_COLLECTION_KIND = 'research.collection';

export interface SaveResearchReportInput {
  id: string;
  taskId: string;
  opportunityIds: string[];
  /** Products covered by the report; defaults to none. */
  productIds?: string[] | undefined;
  format: ReportFormat;
  filePath: string;
  generatedAt: string;
  evidenceIds: string[];
  /** Raw report document snapshot, kept so re-exports stay lossless. */
  document?: unknown | undefined;
  createdAt?: string | undefined;
}

export interface ListReportRecordsOptions {
  taskId?: string | undefined;
  /** Only reports whose persisted product ids contain this product. */
  productId?: string | undefined;
  format?: ReportFormat | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
}

type ResearchReportRow = typeof researchReports.$inferSelect;

/** Persistence for generated research report rows; task rows live in TaskJobRepository. */
export class ResearchReportRepository {
  constructor(private readonly db: DatabaseClient) {}

  saveReport(input: SaveResearchReportInput): ResearchReport {
    const row = this.db
      .insert(researchReports)
      .values({
        id: input.id,
        taskId: input.taskId,
        opportunityIdsJson: JSON.stringify(input.opportunityIds),
        productIdsJson: JSON.stringify(input.productIds ?? []),
        format: input.format,
        filePath: input.filePath,
        generatedAt: input.generatedAt,
        evidenceIdsJson: JSON.stringify(input.evidenceIds),
        documentJson: input.document === undefined ? null : JSON.stringify(input.document),
        createdAt: input.createdAt ?? nowIso(),
      })
      .returning()
      .get();

    return toReport(row);
  }

  findReport(id: string): ResearchReport | undefined {
    const row = this.db.select().from(researchReports).where(eq(researchReports.id, id)).get();
    return row ? toReport(row) : undefined;
  }

  findReportDocument(id: string): Record<string, unknown> | undefined {
    const row = this.db.select().from(researchReports).where(eq(researchReports.id, id)).get();
    if (row === undefined || row.documentJson === null) return undefined;
    const parsed = parseJson<unknown>(row.documentJson, undefined);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  }

  /** Deletes one report record; returns `false` when it did not exist. */
  deleteReport(id: string): boolean {
    return this.db.delete(researchReports).where(eq(researchReports.id, id)).run().changes > 0;
  }

  /** Deletes every report row owned by a task; returns the deleted row count. */
  deleteReportsForTask(taskId: string): number {
    return this.db.delete(researchReports).where(eq(researchReports.taskId, taskId)).run().changes;
  }

  listReports(taskId: string): ResearchReport[] {
    return this.db
      .select()
      .from(researchReports)
      .where(eq(researchReports.taskId, taskId))
      .orderBy(desc(researchReports.generatedAt))
      .all()
      .map(toReport);
  }

  /**
   * Lists report records across tasks, newest first.
   *
   * Ordering is `generatedAt DESC` with the id as a stable tie-breaker so
   * offset-based pagination cannot shuffle rows generated at the same instant.
   * All arguments are optional: omitting `limit` returns every matching row.
   */
  listReportRecords(options: ListReportRecordsOptions = {}): ResearchReport[] {
    const conditions = [];
    if (options.taskId !== undefined) {
      conditions.push(eq(researchReports.taskId, options.taskId));
    }
    if (options.productId !== undefined) {
      conditions.push(
        sql`EXISTS (SELECT 1 FROM json_each(${researchReports.productIdsJson}) WHERE json_each.value = ${options.productId})`,
      );
    }
    if (options.format !== undefined) {
      conditions.push(eq(researchReports.format, options.format));
    }

    const ordered = this.db
      .select()
      .from(researchReports)
      .where(and(...conditions))
      .orderBy(desc(researchReports.generatedAt), desc(researchReports.id));

    const rows =
      options.limit === undefined
        ? ordered.all()
        : ordered
            .limit(options.limit)
            .offset(options.offset ?? 0)
            .all();

    return rows.map(toReport);
  }
}

function toReport(row: ResearchReportRow): ResearchReport {
  return {
    id: row.id,
    taskId: row.taskId,
    opportunityIds: parseJson<string[]>(row.opportunityIdsJson, []),
    productIds: parseJson<string[]>(row.productIdsJson, []),
    format: row.format as ReportFormat,
    filePath: row.filePath,
    generatedAt: row.generatedAt,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
  };
}
