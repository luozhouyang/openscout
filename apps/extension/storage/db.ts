import type {
  AuthState,
  CollectAction,
  CollectionFailure,
  QuickCaptureRequest,
} from '@product-scout/contracts';
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';

/** IndexedDB database shared by every extension storage module. */
export const DATABASE_NAME = 'product-intelligence';
/**
 * Optional value fields (such as `ResultRecord.nextCheckpoint`) need no
 * migration: IndexedDB stores the whole object and older rows simply read back
 * without the property. Bump this only when object stores or indexes change.
 */
export const DATABASE_VERSION = 1;

export type TaskStatus = 'accepted' | 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';

/** Lifecycle state persisted for a single collection task. */
export interface TaskRecord {
  taskId: string;
  status: TaskStatus;
  name?: string | undefined;
  platform?: string | undefined;
  action?: string | undefined;
  query?: string | undefined;
  url?: string | undefined;
  maxItems?: number | undefined;
  /** Per-task page cap; overrides the dispatcher default when present. */
  maxPages?: number | undefined;
  /** Expected page login state; a mismatch fails the task without retrying. */
  expectedAuthState?: AuthState | undefined;
  /** Login state observed when the task last ran. Not a credential. */
  authState?: AuthState | undefined;
  /** Scheduled plan that produced the task; empty for manual tasks. */
  scheduleId?: string | undefined;
  /** When true results stay local and are never sent as desktop envelopes. */
  localOnly?: boolean | undefined;
  checkpoint?: string | undefined;
  recordsCollected: number;
  resultCount?: number | undefined;
  /** Desktop delivery attempt id echoed on accepted/heartbeat/failed events. */
  attemptId?: string | undefined;
  /** Timestamp when the current accepted pass began. */
  acceptedAt?: string | undefined;
  error?: string | undefined;
  /** Stable error classification for `task.failed` (e.g. EXTRACTION_FAILED). */
  errorCode?: string | undefined;
  /** Structured failure retained for retry scheduling and diagnostics. */
  failure?: CollectionFailure | undefined;
  createdAt?: string | undefined;
  updatedAt: string;
  /**
   * `session` rows are driven by `CaptureSessionService`, never by the task
   * dispatcher queue, and sync through `collect.session` batches.
   */
  kind?: 'task' | 'quick' | 'session' | undefined;
  /**
   * Highest *contiguous* session batch index acknowledged by the desktop.
   * Out-of-order acknowledgements live in `ackedBatchIndexes` until the gap
   * before them is filled.
   */
  syncedBatchIndex?: number | undefined;
  /** Session batch indexes acknowledged out of order (holes above the prefix). */
  ackedBatchIndexes?: number[] | undefined;
  /** Stable batch index of the empty done marker emitted by `stop()`. */
  doneBatchIndex?: number | undefined;
  /** True once the desktop accepted the session's done marker. */
  doneAcked?: boolean | undefined;
  /** Consecutive non-rate-limit failures per batch index (string keys). */
  batchAttempts?: Record<string, number> | undefined;
  /** Stops session replay after a batch is permanently rejected or exhausted. */
  syncPaused?: boolean | undefined;
  /** Batch index that caused the pause, for the retry action message. */
  syncPausedBatchIndex?: number | undefined;
  title?: string | undefined;
  targetKind?: 'listing' | 'card' | undefined;
  completeness?: number | undefined;
  quickRequest?: QuickCaptureRequest | undefined;
  /** Legacy pre-request quick payload; retained only to read old rows. */
  quickPayload?: unknown;
  syncedAt?: string | undefined;
  ackErrorCode?: string | undefined;
  ackMessage?: string | undefined;
  replayAttempts?: number | undefined;
  /** Browsing tab that initiated the quick add, used for ack feedback. */
  sourceTabId?: number | undefined;
}

/** One batch of records produced by a collection task. */
export interface ResultRecord {
  resultId: string;
  taskId: string;
  platform: string;
  pageUrl: string;
  records: unknown[];
  extractedAt: string;
  pageIndex?: number | undefined;
  chunkIndex?: number | undefined;
  totalChunks?: number | undefined;
  /** Adapter cursor for the page after this chunk, when pagination continues. */
  nextCheckpoint?: string | undefined;
  /** Action that produced the records; `reviews` routes them to the review table. */
  action?: CollectAction | undefined;
  /** Page-level login state at extraction time. Not a credential. */
  authState?: AuthState | undefined;
  warnings: string[];
  receivedAt: string;
  /** Set once the desktop acknowledged chunk ingestion; confirmed rows skip replay. */
  deliveredAt?: string | undefined;
}

/** Resume information for a task that may be interrupted by a restart. */
export interface CheckpointRecord {
  taskId: string;
  updatedAt: string;
  pageIndex?: number | undefined;
  cursor?: string | undefined;
  url?: string | undefined;
  data?: unknown;
}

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
