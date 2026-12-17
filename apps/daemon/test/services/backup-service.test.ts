import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createDatabase, ListingRepository, type DatabaseHandle } from '@openscout/database';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { BackupService, BackupServiceError } from '../../src/services/backup-service.ts';

let root: string;
let databasePath: string;
let backupsDir: string;
let settingsPath: string;
let skillsDir: string;
let handle: DatabaseHandle;
let service: BackupService;

async function seedListing(id: string, externalId: string, title: string): Promise<void> {
  new ListingRepository(handle.db).upsert({
    id,
    platformId: 'etsy',
    externalId,
    url: `https://www.etsy.com/listing/${externalId}`,
    title,
    imageUrls: [],
    attributes: {},
    firstSeenAt: '2026-12-01T00:00:00.000Z',
    lastSeenAt: '2026-12-01T00:00:00.000Z',
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'backup-service-'));
  databasePath = join(root, 'database', 'main.sqlite');
  backupsDir = join(root, 'database', 'backups');
  settingsPath = join(root, 'settings.json');
  skillsDir = join(root, 'skills');

  await mkdir(join(root, 'database'), { recursive: true });
  await mkdir(join(skillsDir, 'keyword-research'), { recursive: true });
  await writeFile(settingsPath, JSON.stringify({ theme: 'dark' }), 'utf8');
  await writeFile(join(skillsDir, 'keyword-research', 'SKILL.md'), '# Keyword research', 'utf8');

  handle = createDatabase({ path: databasePath, runMigrations: true });
  await seedListing('listing-1', '123', 'Original listing');

  service = new BackupService({
    databasePath,
    backupsDir,
    settingsPath,
    skillsDir,
    handle,
    openDatabase: (path) => createDatabase({ path }),
    now: () => new Date('2026-12-07T00:00:00.000Z'),
  });
});

afterEach(async () => {
  try {
    service.database.close();
  } catch {
    // A failed-restore test may already have closed the handle.
  }
  await rm(root, { recursive: true, force: true });
});

describe('BackupService', () => {
  it('backs up the database, settings and skills into a bundle', async () => {
    const result = await service.backup();

    const entries = await readdir(result.directory);
    expect(entries).toEqual(
      expect.arrayContaining(['manifest.json', 'main.sqlite', 'settings.json', 'skills']),
    );
    expect(result.manifest.databaseFile).toBe('main.sqlite');
    expect(result.manifest.hasSettings).toBe(true);
    expect(result.manifest.skillsFiles).toBe(1);

    const manifest = JSON.parse(await readFile(join(result.directory, 'manifest.json'), 'utf8'));
    expect(manifest.reason).toBe('manual');

    const backupDatabase = createDatabase({ path: join(result.directory, 'main.sqlite') });
    try {
      expect(
        new ListingRepository(backupDatabase.db).findByPlatformExternalId('etsy', '123')?.title,
      ).toBe('Original listing');
    } finally {
      backupDatabase.close();
    }
  });

  it('requires explicit confirmation before restoring', async () => {
    const backup = await service.backup();
    await seedListing('listing-2', '456', 'After backup');

    await expect(service.restore(backup.directory, { confirm: false })).rejects.toMatchObject({
      code: 'confirmation_required',
    } satisfies Partial<BackupServiceError>);

    expect(
      new ListingRepository(service.database.db).findByPlatformExternalId('etsy', '456')?.title,
    ).toBe('After backup');
  });

  it('takes a pre-restore backup, then replaces the database, settings and skills', async () => {
    const backup = await service.backup();
    await seedListing('listing-2', '456', 'After backup');
    await rm(settingsPath);
    await rm(join(skillsDir, 'keyword-research'), { recursive: true });

    const result = await service.restore(backup.directory, { confirm: true });

    expect(result.settingsRestored).toBe(true);
    expect(result.skillsRestored).toBe(true);
    expect(result.preRestoreBackup).toContain('backups');

    const listings = new ListingRepository(service.database.db);
    expect(listings.findByPlatformExternalId('etsy', '123')?.title).toBe('Original listing');
    expect(listings.findByPlatformExternalId('etsy', '456')).toBeUndefined();

    expect(JSON.parse(await readFile(settingsPath, 'utf8'))).toEqual({ theme: 'dark' });
    expect(await readdir(join(skillsDir, 'keyword-research'))).toEqual(['SKILL.md']);

    const backups = await readdir(backupsDir);
    expect(backups.length).toBe(2);
    const preRestore = backups.find((name) => name !== backup.directory.split('/').pop());
    expect(preRestore).toBeDefined();
    const preManifest = JSON.parse(
      await readFile(join(backupsDir, preRestore ?? '', 'manifest.json'), 'utf8'),
    );
    expect(preManifest.reason).toBe('pre-restore');
  });

  it('rejects a manifest database path that escapes the backup directory', async () => {
    const malicious = join(root, 'malicious-backup');
    await mkdir(malicious, { recursive: true });
    await writeFile(
      join(malicious, 'manifest.json'),
      JSON.stringify({
        version: 1,
        createdAt: '2026-12-07T00:00:00.000Z',
        reason: 'manual',
        databaseFile: '../../src/outside.sqlite',
        hasSettings: false,
        skillsFiles: 0,
      }),
    );
    await writeFile(join(root, 'outside.sqlite'), 'not a database');

    await expect(service.restore(malicious, { confirm: true })).rejects.toMatchObject({
      code: 'invalid_backup',
    });

    expect(
      new ListingRepository(service.database.db).findByPlatformExternalId('etsy', '123')?.title,
    ).toBe('Original listing');
  });

  it('validates the backup database before replacing the live one', async () => {
    const corrupt = join(root, 'corrupt-backup');
    await mkdir(corrupt, { recursive: true });
    await writeFile(
      join(corrupt, 'manifest.json'),
      JSON.stringify({
        version: 1,
        createdAt: '2026-12-07T00:00:00.000Z',
        reason: 'manual',
        databaseFile: 'main.sqlite',
        hasSettings: false,
        skillsFiles: 0,
      }),
    );
    await writeFile(join(corrupt, 'main.sqlite'), 'definitely not sqlite');

    await expect(service.restore(corrupt, { confirm: true })).rejects.toMatchObject({
      code: 'invalid_backup',
    });

    expect(
      new ListingRepository(service.database.db).findByPlatformExternalId('etsy', '123')?.title,
    ).toBe('Original listing');
  });

  it('rolls back to the original database when reopening fails', async () => {
    const backup = await service.backup();

    const failing = new BackupService({
      databasePath,
      backupsDir,
      settingsPath,
      skillsDir,
      handle,
      openDatabase: () => {
        throw new Error('reopen failed');
      },
      now: () => new Date('2026-12-07T00:00:01.000Z'),
    });

    await expect(failing.restore(backup.directory, { confirm: true })).rejects.toMatchObject({
      code: 'io_error',
    });

    const verify = createDatabase({ path: databasePath });
    try {
      expect(new ListingRepository(verify.db).findByPlatformExternalId('etsy', '123')?.title).toBe(
        'Original listing',
      );
      expect(verify.sqlite.pragma('integrity_check', { simple: true })).toBe('ok');
    } finally {
      verify.close();
    }
  });
});
