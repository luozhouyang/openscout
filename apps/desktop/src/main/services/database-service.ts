import { existsSync } from 'node:fs';
import { mkdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import type { DatabaseBackupInput, DatabaseBackupResult, DatabaseInfo } from '@openscout/contracts';
import { backupDatabase, type DatabaseHandle } from '@openscout/database';
import { AppError } from '@openscout/shared';

/**
 * Local SQLite diagnostics and backups (Spec §16.1/§16.3).
 *
 * Every value comes from the live handle or the filesystem: the service never
 * reports a placeholder path, size or schema version. Opening the database and
 * running migrations remains the composition root's job; `resolveMigrationsFolder`
 * is the shared path rule so development and packaged builds cannot drift.
 */

export interface DatabaseServiceOptions {
  handle: DatabaseHandle;
  databasePath: string;
  /** Defaults to `<databasePath dir>/backups`. */
  backupsDir: string;
  now?: () => Date;
}

export interface ResolveMigrationsFolderOptions {
  isPackaged: boolean;
  /** Electron's `process.resourcesPath`; required when packaged. */
  resourcesPath?: string;
  /** Electron's `app.getAppPath()` in development (`apps/desktop`). */
  appPath?: string;
  /** Fallback search start when `appPath` is unavailable. */
  cwd?: string;
}

function findRepoRoot(start: string): string | undefined {
  let current = resolve(start);
  for (;;) {
    if (existsSync(join(current, 'pnpm-workspace.yaml'))) {
      return current;
    }
    const parent = resolve(current, '..');
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

/**
 * Packaged builds use electron-builder's `<resources>/drizzle` copy. In
 * development the bundled main file freezes `import.meta.url`, so walk up from
 * the Electron app path to the repo root and point at the database package's
 * real source migrations.
 */
export function resolveMigrationsFolder(options: ResolveMigrationsFolderOptions): string {
  if (options.isPackaged) {
    const resourcesPath =
      options.resourcesPath ??
      (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resourcesPath === undefined || resourcesPath.trim() === '') {
      throw new AppError(
        'INTERNAL_ERROR',
        'resourcesPath is required to resolve drizzle migrations in a packaged app',
      );
    }
    return join(resourcesPath, 'drizzle');
  }

  const root =
    findRepoRoot(options.appPath ?? options.cwd ?? process.cwd()) ?? findRepoRoot(process.cwd());
  if (root === undefined) {
    throw new AppError(
      'INTERNAL_ERROR',
      'Could not find the repository root to resolve development drizzle migrations',
    );
  }

  const folder = join(root, 'packages', 'database', 'src', 'migrations');
  if (!existsSync(folder)) {
    throw new AppError('INTERNAL_ERROR', `Development migrations folder is missing: ${folder}`, {
      context: { folder },
    });
  }
  return folder;
}

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function isMissingPath(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (isMissingPath(error)) {
      return false;
    }
    throw new AppError('DATABASE_ERROR', `Unable to inspect ${filePath}`, {
      cause: error,
      context: { path: filePath },
    });
  }
}

async function isDirectory(filePath: string): Promise<boolean> {
  try {
    return (await stat(filePath)).isDirectory();
  } catch (error) {
    if (isMissingPath(error)) {
      return false;
    }
    throw new AppError('DATABASE_ERROR', `Unable to inspect ${filePath}`, {
      cause: error,
      context: { path: filePath },
    });
  }
}

/** Resolves symlinks without requiring the final file to exist. */
async function canonicalPath(filePath: string): Promise<string> {
  const absolute = resolve(filePath);
  try {
    return await realpath(absolute);
  } catch {
    const directory = await realpath(dirname(absolute)).catch(() => resolve(dirname(absolute)));
    return join(directory, basename(absolute));
  }
}

export class DesktopDatabaseService {
  private readonly handle: DatabaseHandle;
  private readonly databasePath: string;
  private readonly backupsDir: string;
  private readonly now: () => Date;

  constructor(options: DatabaseServiceOptions) {
    this.handle = options.handle;
    this.databasePath = resolve(options.databasePath);
    this.backupsDir = resolve(options.backupsDir);
    this.now = options.now ?? (() => new Date());
  }

  async getInfo(): Promise<DatabaseInfo> {
    const sizeBytes = await this.databaseSize(this.databasePath);
    const journalMode = this.handle.sqlite.pragma('journal_mode', { simple: true });

    return {
      path: this.databasePath,
      sizeBytes,
      schemaVersion: this.schemaVersion(),
      walMode: String(journalMode).toLowerCase() === 'wal',
    };
  }

  async backup(input: DatabaseBackupInput = {}): Promise<DatabaseBackupResult> {
    const createdAt = this.now();
    const destination = await this.resolveBackupDestination(input.destinationPath, createdAt);

    if (await this.isLiveDatabasePath(destination)) {
      throw new AppError(
        'INVALID_INPUT',
        'Refusing to back up the database over the live database',
        {
          context: { destination, databasePath: this.databasePath },
        },
      );
    }

    const directory = dirname(destination);
    // Write beside the target, then rename: a failed backup can never delete
    // an existing file at the destination.
    const temporary = join(
      directory,
      `${basename(destination)}.tmp-${process.pid}-${Date.now().toString(36)}`,
    );

    try {
      await mkdir(directory, { recursive: true });
      await backupDatabase(this.handle, temporary);
      await rename(temporary, destination);
      const sizeBytes = await this.databaseSize(destination);
      return {
        filePath: destination,
        sizeBytes,
        createdAt: createdAt.toISOString(),
      };
    } catch (error) {
      // Only the temp file belongs to this attempt; the destination is untouched.
      await rm(temporary, { force: true }).catch(() => undefined);
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('DATABASE_ERROR', `Database backup failed: ${(error as Error).message}`, {
        cause: error,
        context: { destination },
      });
    }
  }

  private schemaVersion(): string {
    let hasMigrationsTable: unknown;
    try {
      hasMigrationsTable = this.handle.sqlite
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
        )
        .get();
    } catch (error) {
      throw new AppError('DATABASE_ERROR', 'Unable to read the database schema version', {
        cause: error,
        context: { databasePath: this.databasePath },
      });
    }
    if (hasMigrationsTable === undefined) {
      return '0';
    }

    try {
      const row = this.handle.sqlite
        .prepare(
          'SELECT hash AS hash FROM __drizzle_migrations ORDER BY created_at DESC, rowid DESC LIMIT 1',
        )
        .get() as { hash?: unknown } | undefined;
      const hash = row?.hash;
      if (typeof hash !== 'string' || hash.length === 0) {
        throw new AppError('DATABASE_ERROR', 'The latest Drizzle migration has no hash', {
          context: { databasePath: this.databasePath },
        });
      }
      return hash;
    } catch (error) {
      if (error instanceof AppError) {
        throw error;
      }
      throw new AppError('DATABASE_ERROR', 'Unable to read the database schema version', {
        cause: error,
        context: { databasePath: this.databasePath },
      });
    }
  }

  private async databaseSize(filePath: string): Promise<number> {
    try {
      const info = await stat(filePath);
      return info.isFile() ? info.size : 0;
    } catch (error) {
      if (isMissingPath(error)) {
        return 0;
      }
      throw new AppError('DATABASE_ERROR', `Unable to stat database at ${filePath}`, {
        cause: error,
        context: { path: filePath },
      });
    }
  }

  private async resolveBackupDestination(
    requested: string | undefined,
    createdAt: Date,
  ): Promise<string> {
    const baseName = `backup-${timestamp(createdAt)}.sqlite`;

    if (requested === undefined || requested.trim() === '') {
      return this.uniquePath(join(this.backupsDir, baseName));
    }

    const absolute = resolve(requested);
    if (await isDirectory(absolute)) {
      return this.uniquePath(join(absolute, baseName));
    }
    return absolute;
  }

  private async uniquePath(candidate: string): Promise<string> {
    if (!(await pathExists(candidate))) {
      return candidate;
    }

    const withoutExtension = candidate.endsWith('.sqlite')
      ? candidate.slice(0, -'.sqlite'.length)
      : candidate;
    for (let suffix = 2; suffix < 10_000; suffix += 1) {
      const next = `${withoutExtension}-${suffix}.sqlite`;
      if (!(await pathExists(next))) {
        return next;
      }
    }
    throw new AppError('DATABASE_ERROR', 'Could not find a free backup file name', {
      context: { candidate },
    });
  }

  private async isLiveDatabasePath(candidate: string): Promise<boolean> {
    const canonical = await canonicalPath(candidate);
    const livePaths = await Promise.all(
      [this.databasePath, `${this.databasePath}-wal`, `${this.databasePath}-shm`].map(
        canonicalPath,
      ),
    );
    const normalize = (value: string): string =>
      process.platform === 'win32' ? value.toLowerCase() : value;
    return livePaths.some((live) => normalize(live) === normalize(canonical));
  }
}

export function createDatabaseService(options: DatabaseServiceOptions): DesktopDatabaseService {
  return new DesktopDatabaseService(options);
}
