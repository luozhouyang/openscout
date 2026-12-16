import { asc, eq } from 'drizzle-orm';

import type { ConnectorConfig, DataSource, JsonObject, Platform } from '@openscout/contracts';

import type { DatabaseClient } from '../client.ts';
import { connectorConfigs, dataSources, platforms } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

export type PlatformRecord = Platform & { createdAt: string };

export interface UpsertPlatformInput {
  id: string;
  name: string;
  displayName: string;
  enabled?: boolean | undefined;
  createdAt?: string | undefined;
}

export interface UpsertDataSourceInput {
  id: string;
  name: string;
  sourceType: string;
  enabled?: boolean | undefined;
  config?: JsonObject | undefined;
  createdAt?: string | undefined;
}

export interface UpsertConnectorConfigInput {
  id: string;
  connectorId: string;
  platform: string;
  config?: JsonObject | undefined;
  enabled?: boolean | undefined;
  createdAt?: string | undefined;
}

type PlatformRow = typeof platforms.$inferSelect;
type DataSourceRow = typeof dataSources.$inferSelect;
type ConnectorConfigRow = typeof connectorConfigs.$inferSelect;

export class PlatformRepository {
  constructor(private readonly db: DatabaseClient) {}

  upsert(input: UpsertPlatformInput): PlatformRecord {
    const createdAt = input.createdAt ?? nowIso();
    const updateSet: { name: string; displayName: string; enabled?: boolean } = {
      name: input.name,
      displayName: input.displayName,
    };
    if (input.enabled !== undefined) {
      updateSet.enabled = input.enabled;
    }

    const row = this.db
      .insert(platforms)
      .values({
        id: input.id,
        name: input.name,
        displayName: input.displayName,
        enabled: input.enabled ?? true,
        createdAt,
      })
      .onConflictDoUpdate({
        target: platforms.id,
        set: updateSet,
      })
      .returning()
      .get();

    return toPlatform(row);
  }

  /**
   * Inserts a platform only when no row with the same name exists.
   *
   * Used by the startup catalogue sync: it must never overwrite a display name
   * the user renamed or the enabled flag they turned off, and it must accept an
   * existing row whose id differs from the platform key (for example seeded
   * workspaces).
   */
  ensure(input: UpsertPlatformInput): PlatformRecord {
    const existing = this.findByName(input.name);
    return existing ?? this.upsert(input);
  }

  findById(id: string): PlatformRecord | undefined {
    const row = this.db.select().from(platforms).where(eq(platforms.id, id)).get();
    return row ? toPlatform(row) : undefined;
  }

  findByName(name: string): PlatformRecord | undefined {
    const row = this.db.select().from(platforms).where(eq(platforms.name, name)).get();
    return row ? toPlatform(row) : undefined;
  }

  list(): PlatformRecord[] {
    return this.db.select().from(platforms).all().map(toPlatform);
  }

  setEnabled(id: string, enabled: boolean): void {
    this.db.update(platforms).set({ enabled }).where(eq(platforms.id, id)).run();
  }

  /** Renames a platform in place; returns `undefined` when the id is unknown. */
  updateDisplayName(id: string, displayName: string): PlatformRecord | undefined {
    this.db.update(platforms).set({ displayName }).where(eq(platforms.id, id)).run();
    return this.findById(id);
  }

  upsertDataSource(input: UpsertDataSourceInput): DataSource {
    const updateSet: {
      name: string;
      sourceType: string;
      configJson?: string;
      enabled?: boolean;
    } = {
      name: input.name,
      sourceType: input.sourceType,
    };
    // Omitted fields keep the stored value on update; the insert defaults
    // below only apply to a brand-new row.
    if (input.config !== undefined) {
      updateSet.configJson = stringifyJson(input.config);
    }
    if (input.enabled !== undefined) {
      updateSet.enabled = input.enabled;
    }

    const row = this.db
      .insert(dataSources)
      .values({
        id: input.id,
        name: input.name,
        sourceType: input.sourceType,
        enabled: input.enabled ?? true,
        configJson: stringifyJson(input.config ?? {}),
        createdAt: input.createdAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: dataSources.id,
        set: updateSet,
      })
      .returning()
      .get();

    return toDataSource(row);
  }

  findDataSourceById(id: string): DataSource | undefined {
    const row = this.db.select().from(dataSources).where(eq(dataSources.id, id)).get();
    return row ? toDataSource(row) : undefined;
  }

  /** All data sources, ordered deterministically by name and then id. */
  listDataSources(): DataSource[] {
    return this.db
      .select()
      .from(dataSources)
      .orderBy(asc(dataSources.name), asc(dataSources.id))
      .all()
      .map(toDataSource);
  }

  /** Deletes a data source; returns false when the id is unknown. */
  deleteDataSource(id: string): boolean {
    return this.db.delete(dataSources).where(eq(dataSources.id, id)).run().changes > 0;
  }

  upsertConnectorConfig(input: UpsertConnectorConfigInput): ConnectorConfig {
    const updateSet: {
      connectorId: string;
      platform: string;
      configJson: string;
      enabled?: boolean;
      updatedAt: string;
    } = {
      connectorId: input.connectorId,
      platform: input.platform,
      configJson: stringifyJson(input.config ?? {}),
      updatedAt: nowIso(),
    };
    if (input.enabled !== undefined) {
      updateSet.enabled = input.enabled;
    }

    const row = this.db
      .insert(connectorConfigs)
      .values({
        id: input.id,
        connectorId: input.connectorId,
        platform: input.platform,
        configJson: stringifyJson(input.config ?? {}),
        enabled: input.enabled ?? true,
        createdAt: input.createdAt ?? nowIso(),
        updatedAt: nowIso(),
      })
      .onConflictDoUpdate({
        target: connectorConfigs.id,
        set: updateSet,
      })
      .returning()
      .get();

    return toConnectorConfig(row);
  }

  findConnectorConfigById(id: string): ConnectorConfig | undefined {
    const row = this.db.select().from(connectorConfigs).where(eq(connectorConfigs.id, id)).get();
    return row ? toConnectorConfig(row) : undefined;
  }
}

function toPlatform(row: PlatformRow): PlatformRecord {
  return {
    id: row.id,
    name: row.name,
    displayName: row.displayName,
    enabled: row.enabled,
    createdAt: row.createdAt,
  };
}

function toDataSource(row: DataSourceRow): DataSource {
  return {
    id: row.id,
    name: row.name,
    sourceType: row.sourceType,
    enabled: row.enabled,
    config: parseJson<JsonObject>(row.configJson, {}),
  };
}

function toConnectorConfig(row: ConnectorConfigRow): ConnectorConfig {
  return {
    id: row.id,
    connectorId: row.connectorId,
    platform: row.platform,
    config: parseJson<JsonObject>(row.configJson, {}),
    enabled: row.enabled,
  };
}
