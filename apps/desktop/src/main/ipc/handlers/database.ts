import type { DatabaseBackupInput, DatabaseBackupResult, DatabaseInfo } from '@openscout/contracts';
import { AppError } from '@openscout/shared';

/**
 * Local SQLite diagnostics and backups. The container implements this over the
 * live `DatabaseHandle` and `BackupService`; the handler never fabricates a
 * path, size or schema version.
 */
export interface DatabaseService {
  getInfo(): DatabaseInfo | Promise<DatabaseInfo>;
  backup(input: DatabaseBackupInput): DatabaseBackupResult | Promise<DatabaseBackupResult>;
}

export async function getDatabaseInfo(service: DatabaseService | undefined): Promise<DatabaseInfo> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Database diagnostics are not available yet');
  }
  return service.getInfo();
}

export async function backupDatabase(
  service: DatabaseService | undefined,
  input: DatabaseBackupInput,
): Promise<DatabaseBackupResult> {
  if (service === undefined) {
    throw new AppError('NOT_IMPLEMENTED', 'Database backup is not available yet');
  }
  return service.backup(input);
}
