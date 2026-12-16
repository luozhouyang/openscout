import type { DataSource } from '@openscout/contracts';
import { describe, expect, it, vi } from 'vitest';

import {
  createDataSourcesIpcHandlers,
  type DataSourceStore,
  type DataSourceStoreInput,
} from './data-sources';

function createMemoryStore(): DataSourceStore & {
  rows: Map<string, DataSource>;
  upsert: ReturnType<typeof vi.fn>;
  remove: ReturnType<typeof vi.fn>;
} {
  const rows = new Map<string, DataSource>();
  const upsert = vi.fn((input: DataSourceStoreInput): DataSource => {
    const existing = rows.get(input.id);
    const row: DataSource = {
      id: input.id,
      name: input.name,
      sourceType: input.sourceType,
      enabled: input.enabled ?? existing?.enabled ?? true,
      config: input.config ?? existing?.config ?? {},
    };
    rows.set(row.id, row);
    return row;
  });
  const remove = vi.fn((id: string) => rows.delete(id));

  return {
    rows,
    upsert,
    remove,
    listDataSources: () => [...rows.values()],
    upsertDataSource: upsert,
    deleteDataSource: remove,
  };
}

const SOURCE: DataSource = {
  id: 'source-1',
  name: 'Etsy collector',
  sourceType: 'marketplace',
  enabled: true,
  config: { endpoint: 'https://api.example.com' },
};

describe('data source IPC handlers', () => {
  it('lists every stored source', async () => {
    const store = createMemoryStore();
    store.rows.set(SOURCE.id, SOURCE);
    const handlers = createDataSourcesIpcHandlers({ dataSources: store });

    await expect(handlers.listDataSources()).resolves.toEqual([SOURCE]);
  });

  it('saves a new source with a generated id and enabled default', async () => {
    const store = createMemoryStore();
    const handlers = createDataSourcesIpcHandlers({
      dataSources: store,
      createId: () => 'source-new',
    });

    await expect(
      handlers.saveDataSource({ name: '  New source  ', sourceType: ' schedule ' }),
    ).resolves.toEqual({
      id: 'source-new',
      name: 'New source',
      sourceType: 'schedule',
      enabled: true,
      config: {},
    });
    expect(store.upsert).toHaveBeenCalledWith({
      id: 'source-new',
      name: 'New source',
      sourceType: 'schedule',
    });
  });

  it('updates a source and keeps omitted enabled/config fields', async () => {
    const store = createMemoryStore();
    store.rows.set(SOURCE.id, { ...SOURCE, enabled: false });
    const handlers = createDataSourcesIpcHandlers({ dataSources: store });

    const saved = await handlers.saveDataSource({
      id: SOURCE.id,
      name: 'Renamed collector',
      sourceType: 'marketplace',
    });

    expect(saved).toEqual({
      ...SOURCE,
      name: 'Renamed collector',
      enabled: false,
    });
    expect(store.upsert).toHaveBeenCalledWith({
      id: SOURCE.id,
      name: 'Renamed collector',
      sourceType: 'marketplace',
    });
  });

  it('writes explicit enabled and config values on update', async () => {
    const store = createMemoryStore();
    store.rows.set(SOURCE.id, SOURCE);
    const handlers = createDataSourcesIpcHandlers({ dataSources: store });

    await expect(
      handlers.saveDataSource({
        id: SOURCE.id,
        name: 'Etsy collector',
        sourceType: 'marketplace',
        enabled: false,
        config: { endpoint: 'https://changed.example.com' },
      }),
    ).resolves.toMatchObject({
      enabled: false,
      config: { endpoint: 'https://changed.example.com' },
    });
  });

  it('rejects empty required fields', async () => {
    const store = createMemoryStore();
    const handlers = createDataSourcesIpcHandlers({ dataSources: store });

    await expect(
      handlers.saveDataSource({ name: '   ', sourceType: 'marketplace' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(
      handlers.saveDataSource({ name: 'Source', sourceType: '  ' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(store.upsert).not.toHaveBeenCalled();
  });

  it('deletes idempotently', async () => {
    const store = createMemoryStore();
    store.rows.set(SOURCE.id, SOURCE);
    const handlers = createDataSourcesIpcHandlers({ dataSources: store });

    await expect(handlers.deleteDataSource({ id: SOURCE.id })).resolves.toEqual({ deleted: true });
    await expect(handlers.deleteDataSource({ id: SOURCE.id })).resolves.toEqual({
      deleted: false,
    });
  });

  it('reports NOT_IMPLEMENTED without a store', async () => {
    const handlers = createDataSourcesIpcHandlers({
      dataSources: undefined as unknown as DataSourceStore,
    });

    await expect(handlers.listDataSources()).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(
      handlers.saveDataSource({ name: 'Source', sourceType: 'marketplace' }),
    ).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(handlers.deleteDataSource({ id: 'missing' })).rejects.toMatchObject({
      code: 'NOT_IMPLEMENTED',
    });
  });
});
