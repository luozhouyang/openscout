import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { createDatabase, type DatabaseHandle } from '@openscout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DesktopDatabaseService, resolveMigrationsFolder } from './database-service.ts';

let root: string;
let databasePath: string;
let backupsDir: string;
let handle: DatabaseHandle;
let service: DesktopDatabaseService;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'database-service-'));
  databasePath = join(root, 'database', 'main.sqlite');
  backupsDir = join(root, 'database', 'backups');
  await mkdir(dirname(databasePath), { recursive: true });

  handle = createDatabase({ path: databasePath, runMigrations: true });
  handle.sqlite
    .prepare(
      'INSERT INTO platforms (id, name, display_name, enabled, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run('etsy-test', 'etsy-test', 'Etsy test', 1, '2026-12-07T00:00:00.000Z');

  service = new DesktopDatabaseService({
    handle,
    databasePath,
    backupsDir,
    now: () => new Date('2026-12-07T00:00:00.000Z'),
  });
});

afterEach(async () => {
  handle.close();
  await rm(root, { recursive: true, force: true });
});

describe('DesktopDatabaseService.getInfo', () => {
  it('reports the real path, size, migration hash and WAL mode', async () => {
    const info = await service.getInfo();
    const latest = handle.sqlite
      .prepare('SELECT hash FROM __drizzle_migrations ORDER BY created_at DESC, rowid DESC LIMIT 1')
      .get() as { hash: string };

    expect(info.path).toBe(databasePath);
    expect(info.sizeBytes).toBeGreaterThan(0);
    expect(info.schemaVersion).toBe(latest.hash);
    expect(info.schemaVersion).not.toMatch(/^\d{13}$/u);
    expect(info.walMode).toBe(true);
  });

  it('surfaces an unreadable database instead of reporting a zero version', async () => {
    const broken = new DesktopDatabaseService({
      handle: {
        sqlite: {
          pragma: () => 'wal',
          prepare: () => {
            throw new Error('disk I/O error');
          },
        },
      } as unknown as DatabaseHandle,
      databasePath,
      backupsDir,
    });

    await expect(broken.getInfo()).rejects.toMatchObject({ code: 'DATABASE_ERROR' });
  });
});

describe('DesktopDatabaseService.backup', () => {
  it('writes a consistent backup into the default backups directory', async () => {
    const result = await service.backup({});

    expect(result.filePath.startsWith(backupsDir)).toBe(true);
    expect(result.filePath.endsWith('.sqlite')).toBe(true);
    expect(result.sizeBytes).toBeGreaterThan(0);
    expect(result.createdAt).toBe('2026-12-07T00:00:00.000Z');

    const file = await stat(result.filePath);
    expect(file.size).toBe(result.sizeBytes);

    const backup = createDatabase({ path: result.filePath });
    try {
      const row = backup.sqlite
        .prepare('SELECT display_name AS displayName FROM platforms WHERE id = ?')
        .get('etsy-test') as { displayName: string } | undefined;
      expect(row?.displayName).toBe('Etsy test');
    } finally {
      backup.close();
    }
  });

  it('honours an explicit destination path', async () => {
    const destination = join(root, 'exports', 'manual-backup.sqlite');

    const result = await service.backup({ destinationPath: destination });

    expect(result.filePath).toBe(destination);
    await expect(stat(destination)).resolves.toMatchObject({ size: result.sizeBytes });
  });

  it('refuses to overwrite the live database', async () => {
    await expect(service.backup({ destinationPath: databasePath })).rejects.toThrow(
      'live database',
    );
  });

  it('refuses a symlink that resolves to the live database', async () => {
    if (process.platform === 'win32') {
      return;
    }
    const link = join(root, 'link-to-live.sqlite');
    await symlink(databasePath, link);

    await expect(service.backup({ destinationPath: link })).rejects.toThrow('live database');
  });

  it('does not delete a pre-existing destination when the backup fails', async () => {
    const destination = join(root, 'existing.sqlite');
    await writeFile(destination, 'keep-me', 'utf8');

    const broken = new DesktopDatabaseService({
      handle: {
        sqlite: {
          backup: async () => {
            throw new Error('disk full');
          },
        },
      } as unknown as DatabaseHandle,
      databasePath,
      backupsDir,
      now: () => new Date('2026-12-07T00:00:00.000Z'),
    });

    await expect(broken.backup({ destinationPath: destination })).rejects.toMatchObject({
      code: 'DATABASE_ERROR',
    });
    expect(await readFile(destination, 'utf8')).toBe('keep-me');
  });
});

describe('resolveMigrationsFolder', () => {
  it('uses resourcesPath/drizzle when packaged', () => {
    expect(
      resolveMigrationsFolder({
        isPackaged: true,
        resourcesPath: '/Applications/OpenScout.app/Contents/Resources',
      }),
    ).toBe('/Applications/OpenScout.app/Contents/Resources/drizzle');
  });

  it('resolves the real database package migrations in development', () => {
    const appPath = resolve(import.meta.dirname, '../../..');

    expect(resolveMigrationsFolder({ isPackaged: false, appPath })).toBe(
      resolve(appPath, '../../packages/database/src/migrations'),
    );
  });
});
