import { and, asc, desc, eq } from 'drizzle-orm';

import type {
  SocialSignalPlatform,
  SocialSignalSubjectType,
  SocialSignalType,
} from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { socialSignals } from '../schema/index.ts';
import { nowIso, parseJson } from './json.ts';

export interface InsertSocialSignalInput {
  id: string;
  subjectType: SocialSignalSubjectType;
  subjectId: string;
  platform?: SocialSignalPlatform | undefined;
  signalType: SocialSignalType;
  score?: number | undefined;
  confidence: number;
  sampleSize: number;
  windowFrom: string;
  windowTo: string;
  methodology: string;
  version: string;
  computedAt: string;
  evidenceIds?: string[] | undefined;
  createdAt?: string | undefined;
}

export interface SocialSignalRecord {
  id: string;
  subjectType: SocialSignalSubjectType;
  subjectId: string;
  platform: SocialSignalPlatform;
  signalType: SocialSignalType;
  score?: number | undefined;
  confidence: number;
  sampleSize: number;
  windowFrom: string;
  windowTo: string;
  methodology: string;
  version: string;
  computedAt: string;
  evidenceIds: string[];
  createdAt: string;
}

export interface ListLatestSocialSignalsInput {
  signalType?: SocialSignalType | undefined;
  platform?: SocialSignalPlatform | undefined;
}

type SocialSignalRow = typeof socialSignals.$inferSelect;

/**
 * Persistence for computed social signals.
 *
 * Signals are append-only: each computation inserts new rows, and the read
 * side can either return every row for a subject or the newest row per
 * `(platform, signalType)`. Missing scores stay `undefined`, never 0.
 */
export class SocialSignalRepository {
  constructor(private readonly db: DatabaseClient) {}

  insertMany(inputs: InsertSocialSignalInput[]): SocialSignalRecord[] {
    if (inputs.length === 0) {
      return [];
    }

    const rows = this.db.transaction((tx) =>
      tx.insert(socialSignals).values(inputs.map(toValues)).returning().all(),
    );

    const byId = new Map(rows.map((row) => [row.id, row]));
    return inputs.map((input) => {
      const row = byId.get(input.id);
      if (row === undefined) {
        throw new Error(`social signal ${input.id} was not persisted`);
      }
      return toRecord(row);
    });
  }

  /**
   * Newest signal per `(platform, signalType)` for one subject, ordered by
   * signal type, platform and id. Deterministic when computed times tie.
   */
  listLatestForSubject(
    subjectType: SocialSignalSubjectType,
    subjectId: string,
    options: ListLatestSocialSignalsInput = {},
  ): SocialSignalRecord[] {
    const conditions = ['subject_type = ?', 'subject_id = ?'];
    const params: string[] = [subjectType, subjectId];
    if (options.signalType !== undefined) {
      conditions.push('signal_type = ?');
      params.push(options.signalType);
    }
    if (options.platform !== undefined) {
      conditions.push('platform = ?');
      params.push(options.platform);
    }

    const rows = this.db.$client
      .prepare(
        `SELECT id,
                subject_type AS subjectType,
                subject_id AS subjectId,
                platform,
                signal_type AS signalType,
                score,
                confidence,
                sample_size AS sampleSize,
                window_from AS windowFrom,
                window_to AS windowTo,
                methodology,
                version,
                computed_at AS computedAt,
                evidence_ids_json AS evidenceIdsJson,
                created_at AS createdAt
           FROM (
             SELECT social_signals.*,
                    ROW_NUMBER() OVER (
                      PARTITION BY platform, signal_type
                      ORDER BY computed_at DESC, id ASC
                    ) AS rn
               FROM social_signals
              WHERE ${conditions.join(' AND ')}
           ) AS ranked
          WHERE rn = 1
          ORDER BY signalType ASC, platform ASC, id ASC`,
      )
      .all(...params) as SocialSignalRow[];

    return rows.map(toRecord);
  }

  /** Every signal for one subject, newest computed first, then id ascending. */
  listBySubject(
    subjectType: SocialSignalSubjectType,
    subjectId: string,
    limit?: number,
  ): SocialSignalRecord[] {
    let statement = this.db
      .select()
      .from(socialSignals)
      .where(
        and(eq(socialSignals.subjectType, subjectType), eq(socialSignals.subjectId, subjectId)),
      )
      .$dynamic();
    statement = statement.orderBy(desc(socialSignals.computedAt), asc(socialSignals.id));
    if (limit !== undefined) {
      statement = statement.limit(limit);
    }
    return statement.all().map(toRecord);
  }
}

function toValues(input: InsertSocialSignalInput) {
  return {
    id: input.id,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    platform: input.platform ?? '*',
    signalType: input.signalType,
    score: input.score ?? null,
    confidence: input.confidence,
    sampleSize: input.sampleSize,
    windowFrom: input.windowFrom,
    windowTo: input.windowTo,
    methodology: input.methodology,
    version: input.version,
    computedAt: input.computedAt,
    evidenceIdsJson: JSON.stringify(input.evidenceIds ?? []),
    createdAt: input.createdAt ?? nowIso(),
  };
}

function toRecord(row: SocialSignalRow): SocialSignalRecord {
  return {
    id: row.id,
    subjectType: row.subjectType as SocialSignalSubjectType,
    subjectId: row.subjectId,
    platform: row.platform as SocialSignalPlatform,
    signalType: row.signalType as SocialSignalType,
    ...(row.score === null ? {} : { score: row.score }),
    confidence: row.confidence,
    sampleSize: row.sampleSize,
    windowFrom: row.windowFrom,
    windowTo: row.windowTo,
    methodology: row.methodology,
    version: row.version,
    computedAt: row.computedAt,
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
    createdAt: row.createdAt,
  };
}
