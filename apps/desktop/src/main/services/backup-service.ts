import {
  copyFile,
  cp,
  lstat,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';

import { backupDatabase, createDatabase, type DatabaseHandle } from '@openscout/database';

/**
 * Backup and restore (Spec §16.3).
 *
 * A backup is a directory bundle:
 *
 *   backup-<timestamp>/
 *     manifest.json
 *     main.sqlite      (consistent online SQLite backup)
 *     settings.json
 *     skills/
 *
 * Restore always takes a pre-restore backup first and refuses to run without
 * explicit user confirmation. The backup database is validated before the live
 * file is touched and the swap is staged/rolled back atomically.
 */

const BACKUP_VERSION = 1;
const SQLITE_HEADER = 'SQLite format 3\u0000';

export interface BackupManifest {
  version: number;
  createdAt: string;
  reason: string;
  databaseFile: string;
  hasSettings: boolean;
  skillsFiles: number;
}

export interface BackupResult {
  directory: string;
  manifest: BackupManifest;
}

export interface RestoreOptions {
  /** Must be `true`; the caller confirms in the UI. */
  confirm: boolean;
}

export interface RestoreResult {
  restoredFrom: string;
  preRestoreBackup: string;
  settingsRestored: boolean;
  skillsRestored: boolean;
}

export type BackupServiceErrorCode =
  | 'confirmation_required'
  | 'invalid_backup'
  | 'restore_unavailable'
  | 'io_error';

export class BackupServiceError extends Error {
  constructor(
    readonly code: BackupServiceErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'BackupServiceError';
  }
}

export interface BackupServiceOptions {
  /** Live database file; the online backup API reads through the handle. */
  databasePath: string;
  backupsDir: string;
  settingsPath?: string;
  skillsDir?: string;
  /** Current live handle. Replaced after a successful restore. */
  handle: DatabaseHandle;
  /** Re-opens the database after restore; required for `restore()`. */
  openDatabase?: (path: string) => DatabaseHandle;
  now?: () => Date;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function countFiles(root: string): Promise<number> {
  try {
    const entries = await readdir(root, { recursive: true, withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).length;
  } catch {
    return 0;
  }
}

function timestamp(date: Date): string {
  return date.toISOString().replace(/[:.]/g, '-');
}

function isInside(base: string, candidate: string): boolean {
  const normalizedBase = base.endsWith(sep) ? base : `${base}${sep}`;
  return candidate === base || candidate.startsWith(normalizedBase);
}

function isPlainFileName(value: string): boolean {
  return (
    value.length > 0 &&
    value === basename(value) &&
    !isAbsolute(value) &&
    !value.includes('/') &&
    !value.includes('\\') &&
    value !== '.' &&
    value !== '..'
  );
}

export class BackupService {
  private readonly databasePath: string;
  private readonly backupsDir: string;
  private readonly settingsPath: string | undefined;
  private readonly skillsDir: string | undefined;
  private readonly openDatabase: ((path: string) => DatabaseHandle) | undefined;
  private readonly now: () => Date;
  private handle: DatabaseHandle;

  constructor(options: BackupServiceOptions) {
    this.databasePath = resolve(options.databasePath);
    this.backupsDir = resolve(options.backupsDir);
    this.settingsPath =
      options.settingsPath === undefined ? undefined : resolve(options.settingsPath);
    this.skillsDir = options.skillsDir === undefined ? undefined : resolve(options.skillsDir);
    this.openDatabase = options.openDatabase;
    this.now = options.now ?? (() => new Date());
    this.handle = options.handle;
  }

  /** Current database handle (changes after a restore). */
  get database(): DatabaseHandle {
    return this.handle;
  }

  async backup(reason = 'manual'): Promise<BackupResult> {
    const createdAt = this.now();
    const baseName = `backup-${timestamp(createdAt)}`;
    let directory = join(this.backupsDir, baseName);
    let suffix = 1;

    while (await exists(directory)) {
      suffix += 1;
      directory = join(this.backupsDir, `${baseName}-${suffix}`);
    }

    try {
      await mkdir(directory, { recursive: true });

      const databaseFile = 'main.sqlite';
      await backupDatabase(this.handle, join(directory, databaseFile));

      let hasSettings = false;
      if (this.settingsPath !== undefined && (await exists(this.settingsPath))) {
        await copyFile(this.settingsPath, join(directory, 'settings.json'));
        hasSettings = true;
      } else {
        // Keep the bundle shape stable even before the user saves settings.
        await writeFile(join(directory, 'settings.json'), '{}\n', 'utf8');
      }

      let skillsFiles = 0;
      if (this.skillsDir !== undefined && (await exists(this.skillsDir))) {
        await cp(this.skillsDir, join(directory, 'skills'), { recursive: true });
        skillsFiles = await countFiles(join(directory, 'skills'));
      }

      const manifest: BackupManifest = {
        version: BACKUP_VERSION,
        createdAt: createdAt.toISOString(),
        reason,
        databaseFile,
        hasSettings,
        skillsFiles,
      };

      await writeFile(
        join(directory, 'manifest.json'),
        `${JSON.stringify(manifest, null, 2)}\n`,
        'utf8',
      );

      return { directory, manifest };
    } catch (error) {
      // Do not leave a half-written bundle behind.
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
      if (error instanceof BackupServiceError) {
        throw error;
      }
      throw new BackupServiceError('io_error', `backup failed: ${(error as Error).message}`);
    }
  }

  async restore(directory: string, options: RestoreOptions): Promise<RestoreResult> {
    if (options.confirm !== true) {
      throw new BackupServiceError(
        'confirmation_required',
        'restore requires explicit user confirmation',
      );
    }

    const source = resolve(directory);
    const manifest = await this.readManifest(source);

    if (!isPlainFileName(manifest.databaseFile)) {
      throw new BackupServiceError(
        'invalid_backup',
        `manifest databaseFile must be a plain file name: ${manifest.databaseFile}`,
      );
    }

    const backupDatabasePath = resolve(join(source, manifest.databaseFile));
    if (!isInside(source, backupDatabasePath)) {
      throw new BackupServiceError(
        'invalid_backup',
        `manifest databaseFile escapes the backup directory: ${manifest.databaseFile}`,
      );
    }

    if (this.openDatabase === undefined) {
      throw new BackupServiceError(
        'restore_unavailable',
        'restore requires an openDatabase callback to reopen the database',
      );
    }

    if (!(await exists(backupDatabasePath))) {
      throw new BackupServiceError(
        'invalid_backup',
        `backup database missing: ${backupDatabasePath}`,
      );
    }

    const databaseStat = await lstat(backupDatabasePath);
    if (!databaseStat.isFile() || databaseStat.isSymbolicLink()) {
      throw new BackupServiceError(
        'invalid_backup',
        `backup database is not a regular file: ${backupDatabasePath}`,
      );
    }

    const stagedDatabase = `${this.databasePath}.restore-${process.pid}-${Date.now()}`;
    await this.stageAndValidate(backupDatabasePath, stagedDatabase);

    // Never overwrite the live database without a fresh copy of it.
    const preRestore = await this.backup('pre-restore');

    const rollbackPath = `${this.databasePath}.pre-restore-${process.pid}-${Date.now()}`;
    const hadLiveDatabase = await exists(this.databasePath);
    let reopened: DatabaseHandle;
    let swapped = false;

    try {
      this.handle.close();
      if (hadLiveDatabase) {
        await rename(this.databasePath, rollbackPath);
      }
      await rm(`${this.databasePath}-wal`, { force: true });
      await rm(`${this.databasePath}-shm`, { force: true });
      await mkdir(dirname(this.databasePath), { recursive: true });

      try {
        await rename(stagedDatabase, this.databasePath);
        swapped = true;
      } catch (error) {
        if (hadLiveDatabase) {
          await rename(rollbackPath, this.databasePath).catch(() => undefined);
        }
        throw error;
      }

      reopened = this.openDatabase(this.databasePath);
    } catch (error) {
      if (swapped) {
        await rm(this.databasePath, { force: true }).catch(() => undefined);
        if (hadLiveDatabase) {
          await rename(rollbackPath, this.databasePath).catch(() => undefined);
        }
      }
      // Never leave stale WAL/SHM files beside the rolled-back database.
      await rm(`${this.databasePath}-wal`, { force: true }).catch(() => undefined);
      await rm(`${this.databasePath}-shm`, { force: true }).catch(() => undefined);
      await rm(stagedDatabase, { force: true }).catch(() => undefined);

      // Best effort: reopen whatever remains so the service is not left dead.
      try {
        this.handle = this.openDatabase(this.databasePath);
      } catch {
        // The caller can restart the app; the pre-restore bundle still exists.
      }

      throw new BackupServiceError('io_error', `restore failed: ${(error as Error).message}`);
    }

    this.handle = reopened;
    await rm(rollbackPath, { force: true }).catch(() => undefined);

    let settingsRestored = false;
    const backupSettings = join(source, 'settings.json');
    if (manifest.hasSettings && this.settingsPath !== undefined && (await exists(backupSettings))) {
      await mkdir(dirname(this.settingsPath), { recursive: true });
      await copyFile(backupSettings, this.settingsPath);
      settingsRestored = true;
    }

    let skillsRestored = false;
    const backupSkills = join(source, 'skills');
    if (manifest.skillsFiles > 0 && this.skillsDir !== undefined && (await exists(backupSkills))) {
      await rm(this.skillsDir, { recursive: true, force: true });
      await mkdir(dirname(this.skillsDir), { recursive: true });
      await cp(backupSkills, this.skillsDir, { recursive: true });
      skillsRestored = true;
    }

    return {
      restoredFrom: source,
      preRestoreBackup: preRestore.directory,
      settingsRestored,
      skillsRestored,
    };
  }

  /**
   * Copies the candidate database beside the live one and verifies both the
   * SQLite header and `PRAGMA integrity_check` before anything is swapped.
   */
  private async stageAndValidate(source: string, stagedDatabase: string): Promise<void> {
    try {
      await copyFile(source, stagedDatabase);

      const file = await open(stagedDatabase, 'r');
      try {
        const header = Buffer.alloc(16);
        await file.read(header, 0, header.length, 0);
        if (header.toString('utf8') !== SQLITE_HEADER) {
          throw new BackupServiceError(
            'invalid_backup',
            `backup database is not a SQLite file: ${source}`,
          );
        }
      } finally {
        await file.close();
      }

      const candidate = createDatabase({ path: stagedDatabase });
      try {
        const integrity = candidate.sqlite.pragma('integrity_check', { simple: true });
        if (integrity !== 'ok') {
          throw new BackupServiceError(
            'invalid_backup',
            `backup database failed integrity_check: ${String(integrity)}`,
          );
        }

        const table = candidate.sqlite
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'platform_listings'",
          )
          .get();
        if (table === undefined) {
          throw new BackupServiceError(
            'invalid_backup',
            'backup database is missing the platform_listings table',
          );
        }
      } finally {
        candidate.close();
      }

      await rm(`${stagedDatabase}-wal`, { force: true });
      await rm(`${stagedDatabase}-shm`, { force: true });
    } catch (error) {
      await rm(stagedDatabase, { force: true }).catch(() => undefined);
      await rm(`${stagedDatabase}-wal`, { force: true }).catch(() => undefined);
      await rm(`${stagedDatabase}-shm`, { force: true }).catch(() => undefined);
      if (error instanceof BackupServiceError) {
        throw error;
      }
      throw new BackupServiceError(
        'invalid_backup',
        `cannot validate backup database: ${(error as Error).message}`,
      );
    }
  }

  private async readManifest(directory: string): Promise<BackupManifest> {
    const manifestPath = join(directory, 'manifest.json');
    let parsed: unknown;

    try {
      const fileStat = await lstat(manifestPath);
      if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
        throw new Error('manifest is not a regular file');
      }
      parsed = JSON.parse(await readFile(manifestPath, 'utf8'));
    } catch (error) {
      throw new BackupServiceError(
        'invalid_backup',
        `cannot read backup manifest at ${manifestPath}: ${(error as Error).message}`,
      );
    }

    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      (parsed as { version?: unknown }).version !== BACKUP_VERSION ||
      typeof (parsed as { databaseFile?: unknown }).databaseFile !== 'string'
    ) {
      throw new BackupServiceError(
        'invalid_backup',
        `unsupported backup manifest: ${manifestPath}`,
      );
    }

    return parsed as BackupManifest;
  }
}
