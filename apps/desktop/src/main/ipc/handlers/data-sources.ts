import type { DataSource, DataSourceUpsert, JsonObject } from '@openscout/contracts';
import { AppError, newId } from '@openscout/shared';

/**
 * `dataSources.list` / `dataSources.save` / `dataSources.delete` IPC handlers.
 *
 * Registration is performed by the router. The repository owns the persisted
 * defaults: a new row is enabled unless told otherwise, while an update only
 * writes the fields the caller sent, so omitting `enabled`/`config` keeps the
 * stored values instead of clearing them.
 */

export interface DataSourceStoreInput {
  id: string;
  name: string;
  sourceType: string;
  enabled?: boolean | undefined;
  config?: JsonObject | undefined;
}

/** The repository surface these handlers need. */
export interface DataSourceStore {
  listDataSources(): DataSource[] | Promise<DataSource[]>;
  upsertDataSource(input: DataSourceStoreInput): DataSource | Promise<DataSource>;
  deleteDataSource(id: string): boolean | Promise<boolean>;
}

export interface DataSourcesIpcHandlers {
  listDataSources(): Promise<DataSource[]>;
  saveDataSource(input: DataSourceUpsert): Promise<DataSource>;
  deleteDataSource(input: { id: string }): Promise<{ deleted: boolean }>;
}

export interface DataSourcesIpcDependencies {
  dataSources: DataSourceStore;
  /** Defaults to `crypto.randomUUID`; used when a new source has no id. */
  createId?: (() => string) | undefined;
}

function requireStore(store: DataSourceStore | undefined): DataSourceStore {
  if (store === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Data source settings are not available yet');
  }
  return store;
}

function invalidInput(message: string): AppError {
  return new AppError('INVALID_INPUT', message);
}

export function createDataSourcesIpcHandlers(
  dependencies: DataSourcesIpcDependencies,
): DataSourcesIpcHandlers {
  const { dataSources } = dependencies;
  const createId = dependencies.createId ?? newId;

  return {
    async listDataSources(): Promise<DataSource[]> {
      return requireStore(dataSources).listDataSources();
    },

    async saveDataSource(input: DataSourceUpsert): Promise<DataSource> {
      const store = requireStore(dataSources);
      const name = input.name.trim();
      const sourceType = input.sourceType.trim();
      if (name === '') {
        throw invalidInput('Data source name is required');
      }
      if (sourceType === '') {
        throw invalidInput('Data source type is required');
      }

      const id = input.id ?? createId();
      // Only new rows get an explicit `enabled` default. On update the field is
      // omitted when the caller did not send it, letting the repository keep
      // the existing value; `config` follows the same rule.
      return store.upsertDataSource({
        id,
        name,
        sourceType,
        ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
        ...(input.config === undefined ? {} : { config: input.config }),
      });
    },

    /** Idempotent: deleting an unknown id reports `deleted: false`. */
    async deleteDataSource(input: { id: string }): Promise<{ deleted: boolean }> {
      const deleted = await requireStore(dataSources).deleteDataSource(input.id);
      return { deleted };
    },
  };
}
