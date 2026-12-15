import { and, asc, eq, isNotNull, isNull, lte, ne, or } from 'drizzle-orm';

import type { TrackingCadence, TrackingRefreshStatus } from '@product-scout/contracts';

import type { DatabaseClient } from '../client.ts';
import { productTrackingSettings } from '../schema/index.ts';
import { nowIso } from './json.ts';

export interface TrackingSettingsRecord {
  productId: string;
  cadence: TrackingCadence;
  primaryListingId?: string | undefined;
  startedAt?: string | undefined;
  lastRefreshAt?: string | undefined;
  nextRefreshAt?: string | undefined;
  lastRefreshStatus?: TrackingRefreshStatus | undefined;
  lastRefreshError?: string | undefined;
  lastRefreshTaskId?: string | undefined;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertTrackingSettingsInput {
  productId: string;
  cadence?: TrackingCadence | undefined;
  /** `null` clears an optional field; omitted keeps the stored value. */
  primaryListingId?: string | null | undefined;
  startedAt?: string | null | undefined;
  lastRefreshAt?: string | null | undefined;
  nextRefreshAt?: string | null | undefined;
  lastRefreshStatus?: TrackingRefreshStatus | null | undefined;
  lastRefreshError?: string | null | undefined;
  lastRefreshTaskId?: string | null | undefined;
}

type TrackingSettingsRow = typeof productTrackingSettings.$inferSelect;

function toRecord(row: TrackingSettingsRow): TrackingSettingsRecord {
  return {
    productId: row.productId,
    cadence: row.cadence as TrackingCadence,
    ...(row.primaryListingId === null ? {} : { primaryListingId: row.primaryListingId }),
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.lastRefreshAt === null ? {} : { lastRefreshAt: row.lastRefreshAt }),
    ...(row.nextRefreshAt === null ? {} : { nextRefreshAt: row.nextRefreshAt }),
    ...(row.lastRefreshStatus === null
      ? {}
      : { lastRefreshStatus: row.lastRefreshStatus as TrackingRefreshStatus }),
    ...(row.lastRefreshError === null ? {} : { lastRefreshError: row.lastRefreshError }),
    ...(row.lastRefreshTaskId === null ? {} : { lastRefreshTaskId: row.lastRefreshTaskId }),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function latestIso(...values: readonly (string | undefined)[]): string | null {
  const present = values.filter((value): value is string => value !== undefined && value !== '');
  if (present.length === 0) return null;
  return present.sort((left, right) => right.localeCompare(left))[0] ?? null;
}

function latestBase(
  target: TrackingSettingsRecord | undefined,
  sources: readonly TrackingSettingsRecord[],
): TrackingSettingsRecord | undefined {
  const rows = [...(target === undefined ? [] : [target]), ...sources];
  if (rows.length === 0) return undefined;
  return [...rows].sort(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) ||
      left.productId.localeCompare(right.productId),
  )[0];
}

export class TrackingRepository {
  constructor(private readonly db: DatabaseClient) {}

  find(productId: string): TrackingSettingsRecord | undefined {
    const row = this.db
      .select()
      .from(productTrackingSettings)
      .where(eq(productTrackingSettings.productId, productId))
      .get();
    return row === undefined ? undefined : toRecord(row);
  }

  /** Inserts or merges a partial patch; omitted fields keep the stored value. */
  upsert(input: UpsertTrackingSettingsInput): TrackingSettingsRecord {
    const existing = this.find(input.productId);
    const now = nowIso();
    const pick = <T>(next: T | null | undefined, current: T | undefined): T | null =>
      next === undefined ? (current === undefined ? null : current) : next;

    const createdAt = existing?.createdAt ?? now;
    const cadence = input.cadence ?? existing?.cadence ?? 'manual';
    const values = {
      cadence,
      primaryListingId: pick(input.primaryListingId, existing?.primaryListingId),
      startedAt: pick(input.startedAt, existing?.startedAt),
      lastRefreshAt: pick(input.lastRefreshAt, existing?.lastRefreshAt),
      nextRefreshAt: pick(input.nextRefreshAt, existing?.nextRefreshAt),
      lastRefreshStatus: pick(input.lastRefreshStatus, existing?.lastRefreshStatus),
      lastRefreshError: pick(input.lastRefreshError, existing?.lastRefreshError),
      lastRefreshTaskId: pick(input.lastRefreshTaskId, existing?.lastRefreshTaskId),
    };
    this.db
      .insert(productTrackingSettings)
      .values({
        productId: input.productId,
        ...values,
        createdAt,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: productTrackingSettings.productId,
        set: {
          ...values,
          updatedAt: now,
        },
      })
      .run();

    const found = this.find(input.productId);
    if (found === undefined) {
      throw new Error(`tracking settings for ${input.productId} could not be persisted`);
    }
    return found;
  }

  /** Creates a manual tracking row when a product first enters watch/pursue; existing rows stay untouched. */
  ensureTracked(productId: string, startedAt: string): TrackingSettingsRecord {
    const existing = this.find(productId);
    if (existing === undefined) {
      this.upsert({ productId, cadence: 'manual', startedAt });
    } else if (existing.startedAt === undefined) {
      // 离开追踪时 reset 保留了行但清空 startedAt；重新进入只补 startedAt，cadence 保持 manual。
      this.upsert({ productId, startedAt });
    }
    const found = this.find(productId);
    if (found === undefined)
      throw new Error(`tracking settings for ${productId} could not be persisted`);
    return found;
  }

  /** Resets cadence/refresh state when a product leaves watch/pursue (reject/undecided/archive). */
  resetForUntracked(productId: string): void {
    if (this.find(productId) === undefined) return;
    this.upsert({
      productId,
      cadence: 'manual',
      primaryListingId: null,
      startedAt: null,
      nextRefreshAt: null,
      lastRefreshStatus: null,
      lastRefreshError: null,
      lastRefreshTaskId: null,
    });
  }

  /** Moves settings from merged source products into target in one transaction. */
  mergeSettings(targetId: string, sourceIds: readonly string[]): void {
    const sourceRows = sourceIds
      .filter((id) => id !== targetId)
      .map((id) => this.find(id))
      .filter((row): row is TrackingSettingsRecord => row !== undefined);
    if (sourceRows.length === 0) return;
    const target = this.find(targetId);
    const priority = (row: TrackingSettingsRecord) => (row.cadence === 'manual' ? 0 : 1);
    const chosen = [...sourceRows].sort(
      (a, b) =>
        priority(b) - priority(a) ||
        b.updatedAt.localeCompare(a.updatedAt) ||
        a.productId.localeCompare(b.productId),
    )[0] as TrackingSettingsRecord;
    const targetAuto = target !== undefined && target.cadence !== 'manual';
    // target 已有自动 cadence 时保留 target；否则优先采用 source 的非 manual 设置（避免合并后丢失自动刷新意图）。
    const winner = targetAuto || priority(chosen) === 0 ? (target ?? chosen) : chosen;
    const latest = latestBase(target, sourceRows);
    const merged = {
      productId: targetId,
      cadence: winner.cadence,
      startedAt:
        [target?.startedAt, ...sourceRows.map((row) => row.startedAt)]
          .filter((value): value is string => value !== undefined)
          .sort()[0] ?? null,
      primaryListingId: target?.primaryListingId ?? winner.primaryListingId ?? null,
      lastRefreshAt: latestIso(
        target?.lastRefreshAt,
        ...sourceRows.map((row) => row.lastRefreshAt),
      ),
      nextRefreshAt: winner.cadence === 'manual' ? null : (winner.nextRefreshAt ?? null),
      lastRefreshStatus: latest?.lastRefreshStatus ?? null,
      lastRefreshError: latest?.lastRefreshError ?? null,
      lastRefreshTaskId: latest?.lastRefreshTaskId ?? null,
    };
    this.db.transaction(() => {
      this.upsert(merged);
      for (const id of sourceIds) {
        if (id !== targetId) {
          this.db
            .delete(productTrackingSettings)
            .where(eq(productTrackingSettings.productId, id))
            .run();
        }
      }
    });
  }

  /** Auto-cadence rows due at/before now; running rows are excluded to keep max 1 in flight. */
  listDue(now: string): TrackingSettingsRecord[] {
    return this.db
      .select()
      .from(productTrackingSettings)
      .where(
        and(
          ne(productTrackingSettings.cadence, 'manual'),
          isNotNull(productTrackingSettings.nextRefreshAt),
          lte(productTrackingSettings.nextRefreshAt, now),
          or(
            isNull(productTrackingSettings.lastRefreshStatus),
            ne(productTrackingSettings.lastRefreshStatus, 'running'),
          ),
        ),
      )
      .orderBy(asc(productTrackingSettings.nextRefreshAt), asc(productTrackingSettings.productId))
      .all()
      .map(toRecord);
  }

  /** Settings whose last refresh was marked running; reconciled by TrackingService.list/调度前。 */
  listRunning(): TrackingSettingsRecord[] {
    return this.db
      .select()
      .from(productTrackingSettings)
      .where(eq(productTrackingSettings.lastRefreshStatus, 'running'))
      .orderBy(asc(productTrackingSettings.productId))
      .all()
      .map(toRecord);
  }
}
