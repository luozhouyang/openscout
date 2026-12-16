import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

import type {
  CheckpointRecord,
  ResultRecord,
  TaskRecord,
  TaskStatus,
} from '../../runtime/task/model.ts';

export type {
  CheckpointRecord,
  ResultRecord,
  TaskRecord,
  TaskStatus,
} from '../../runtime/task/model.ts';

/** IndexedDB database shared by every extension storage module. */
export const DATABASE_NAME = 'product-intelligence';
/**
 * Optional value fields (such as `ResultRecord.nextCheckpoint`) need no
 * migration: IndexedDB stores the whole object and older rows simply read back
 * without the property. Bump this only when object stores or indexes change.
 */
export const DATABASE_VERSION = 1;

export interface ExtensionDatabase extends DBSchema {
  tasks: {
    key: string;
    value: TaskRecord;
    indexes: { 'by-status': TaskStatus; 'by-updated-at': string };
  };
  results: {
    key: string;
    value: ResultRecord;
    indexes: { 'by-task': string };
  };
  checkpoints: {
    key: string;
    value: CheckpointRecord;
  };
}

type ExtensionDatabaseHandle = IDBPDatabase<ExtensionDatabase>;

const connections = new Map<string, Promise<ExtensionDatabaseHandle>>();

/**
 * Opens (or reuses) the extension database.
 *
 * The connection is cached per database name so the MV3 background context
 * does not pay the open cost for every task update. Writes are keyed by their
 * natural identifiers, which makes replaying a task or result idempotent.
 */
export function getDatabase(name: string = DATABASE_NAME): Promise<ExtensionDatabaseHandle> {
  const cached = connections.get(name);
  if (cached !== undefined) {
    return cached;
  }

  let connection: Promise<ExtensionDatabaseHandle>;
  connection = openDB<ExtensionDatabase>(name, DATABASE_VERSION, {
    upgrade(database) {
      if (!database.objectStoreNames.contains('tasks')) {
        const tasks = database.createObjectStore('tasks', { keyPath: 'taskId' });
        tasks.createIndex('by-status', 'status');
        tasks.createIndex('by-updated-at', 'updatedAt');
      }

      if (!database.objectStoreNames.contains('results')) {
        const results = database.createObjectStore('results', { keyPath: 'resultId' });
        results.createIndex('by-task', 'taskId');
      }

      if (!database.objectStoreNames.contains('checkpoints')) {
        database.createObjectStore('checkpoints', { keyPath: 'taskId' });
      }
    },
    blocked() {
      // Another context holds this database open and must close it before our
      // upgrade can proceed; nothing to do here except log the wait.
      console.warn(`[storage] upgrade blocked for database "${name}"`);
    },
    blocking() {
      // A newer version wants to open: release our connection so it is not
      // blocked forever. The next operation reopens at the new version.
      console.warn(`[storage] closing database "${name}" to unblock an upgrade`);
      connections.delete(name);
      void connection
        .then((database) => {
          database.close();
        })
        .catch(() => undefined);
    },
  }).catch((error: unknown) => {
    connections.delete(name);
    throw error;
  });

  connections.set(name, connection);
  return connection;
}

/** Closes the cached connection for one database, if it is open. */
export async function closeDatabase(name: string = DATABASE_NAME): Promise<void> {
  const connection = connections.get(name);
  connections.delete(name);
  if (connection === undefined) {
    return;
  }

  try {
    (await connection).close();
  } catch (error) {
    console.warn(`[storage] failed to close database "${name}"`, error);
  }
}

/** Closes every cached database connection. Used by tests and shutdown. */
export async function closeAllDatabases(): Promise<void> {
  await Promise.all([...connections.keys()].map((name) => closeDatabase(name)));
}

/** Deletes a database, including any cached connection. Used by tests. */
export async function deleteDatabase(name: string = DATABASE_NAME): Promise<void> {
  await closeDatabase(name);
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => {
      resolve();
    };
    request.onerror = () => {
      reject(request.error ?? new Error(`Failed to delete database "${name}"`));
    };
    // A stale connection from another context must not hang the caller.
    request.onblocked = () => {
      console.warn(`[storage] delete blocked for database "${name}"`);
      resolve();
    };
  });
}

/** Deletes every IndexedDB database visible to the current context. */
export async function deleteAllDatabases(): Promise<void> {
  await closeAllDatabases();
  if (typeof indexedDB.databases !== 'function') {
    return;
  }

  const databases = await indexedDB.databases();
  await Promise.all(
    databases
      .map((database) => database.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0)
      .map((name) => deleteDatabase(name)),
  );
}
