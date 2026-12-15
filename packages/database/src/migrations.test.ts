import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { createDatabase } from './client.ts';

const MIGRATIONS_FOLDER = fileURLToPath(new URL('./migrations', import.meta.url));
const BACKFILL_TAG = '0011_social_backfill_legacy_rows';
const LEGACY_TIME = '2026-12-01T00:00:00.000Z';

// Real evidence ids are `evidence-social-<32 hex>`; the entity kind lives in
// the hashed input, not in the id.
const COMMENT_EVIDENCE_ID = `evidence-social-${'a'.repeat(32)}`;
const POST_EVIDENCE_ID = `evidence-social-${'b'.repeat(32)}`;
const ALREADY_PREFIXED_EVIDENCE_ID = `evidence-social-${'c'.repeat(32)}`;
const NULL_SOURCE_EVIDENCE_ID = `evidence-social-${'d'.repeat(32)}`;
const PREFIX_DECOY_EVIDENCE_ID = 'evidence-social-comment-decoy';

interface MigrationEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface MigrationJournal {
  version: string;
  dialect: string;
  entries: MigrationEntry[];
}

async function readJournal(): Promise<MigrationJournal> {
  const raw = await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8');
  return JSON.parse(raw) as MigrationJournal;
}

function migrationCount(handle: ReturnType<typeof createDatabase>): number {
  const row = handle.sqlite.prepare('SELECT count(*) AS count FROM __drizzle_migrations').get() as {
    count: number;
  };
  return row.count;
}

describe('migration journal', () => {
  it('keeps entries contiguous, ordered and backed by a SQL file', async () => {
    const journal = await readJournal();

    expect(journal.entries.length).toBeGreaterThan(0);
    journal.entries.forEach((entry, index) => {
      expect(entry.idx).toBe(index);
      // Parallel branches can reserve an earlier number (0016 listing market);
      // the numeric prefix must never fall behind the journal position.
      const prefix = Number(entry.tag.slice(0, 4));
      expect(Number.isInteger(prefix)).toBe(true);
      expect(prefix).toBeGreaterThanOrEqual(index);
    });

    for (const entry of journal.entries) {
      const sql = await readFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), 'utf8');
      expect(sql.trim().length, entry.tag).toBeGreaterThan(0);
    }
  });

  it('applies every journal entry to a fresh database', async () => {
    const journal = await readJournal();
    const handle = createDatabase({ path: ':memory:', runMigrations: true });
    try {
      expect(migrationCount(handle)).toBe(journal.entries.length);
      // The legacy backfill is a no-op on an empty database.
      expect(
        handle.sqlite.prepare('SELECT count(*) AS count FROM social_ingest_runs').get(),
      ).toEqual({ count: 0 });
    } finally {
      handle.close();
    }
  });

  it('backfills legacy rows when upgrading a database created before 0011', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'database-migrations-'));
    const legacyFolder = join(directory, 'legacy-migrations');
    const databasePath = join(directory, 'db.sqlite');

    try {
      const journal = await readJournal();
      const backfillIndex = journal.entries.findIndex((entry) => entry.tag === BACKFILL_TAG);
      expect(backfillIndex).toBeGreaterThan(0);
      const legacyEntries = journal.entries.slice(0, backfillIndex);

      // Recreate a database that stopped at the migration before 0011.
      await mkdir(join(legacyFolder, 'meta'), { recursive: true });
      for (const entry of legacyEntries) {
        await cp(
          join(MIGRATIONS_FOLDER, `${entry.tag}.sql`),
          join(legacyFolder, `${entry.tag}.sql`),
        );
      }
      await writeFile(
        join(legacyFolder, 'meta', '_journal.json'),
        JSON.stringify({ ...journal, entries: legacyEntries }),
        'utf8',
      );

      const old = createDatabase({
        path: databasePath,
        runMigrations: true,
        migrationsFolder: legacyFolder,
      });
      try {
        const insertRun = old.sqlite.prepare(
          `INSERT INTO social_ingest_runs (id, kind, access_method, provider, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        insertRun.run(
          'run-legacy',
          'zeeschuimer-import',
          'provider',
          'zeeschuimer',
          'completed',
          LEGACY_TIME,
        );
        insertRun.run(
          'run-provider',
          'provider',
          'provider',
          'zeeschuimer',
          'completed',
          LEGACY_TIME,
        );
        insertRun.run('run-api', 'api', 'api', 'official', 'completed', LEGACY_TIME);

        const insertEvidence = old.sqlite.prepare(
          `INSERT INTO evidence (id, source_type, source_id, collected_at, metadata_json)
           VALUES (?, ?, ?, ?, ?)`,
        );
        // Comment evidence is identified by metadata.postExternalId, not by id.
        insertEvidence.run(
          COMMENT_EVIDENCE_ID,
          'user_provided',
          'reddit:c-1',
          LEGACY_TIME,
          JSON.stringify({ platform: 'reddit', postExternalId: 'r-1' }),
        );
        insertEvidence.run(
          POST_EVIDENCE_ID,
          'user_provided',
          'reddit:p-1',
          LEGACY_TIME,
          JSON.stringify({ platform: 'reddit' }),
        );
        insertEvidence.run(
          ALREADY_PREFIXED_EVIDENCE_ID,
          'user_provided',
          'comment:tiktok:c-2',
          LEGACY_TIME,
          JSON.stringify({ postExternalId: 'tt-2' }),
        );
        insertEvidence.run(
          NULL_SOURCE_EVIDENCE_ID,
          'user_provided',
          null,
          LEGACY_TIME,
          JSON.stringify({ postExternalId: 'r-2' }),
        );
        // A comment-looking id without postExternalId is post/other evidence.
        insertEvidence.run(
          PREFIX_DECOY_EVIDENCE_ID,
          'user_provided',
          'reddit:decoy',
          LEGACY_TIME,
          JSON.stringify({ platform: 'reddit' }),
        );

        expect(migrationCount(old)).toBe(legacyEntries.length);
      } finally {
        old.close();
      }

      // Opening with the real folder applies only 0011.
      const upgraded = createDatabase({ path: databasePath, runMigrations: true });
      try {
        expect(migrationCount(upgraded)).toBe(journal.entries.length);

        const runKinds = Object.fromEntries(
          (
            upgraded.sqlite
              .prepare('SELECT id, kind FROM social_ingest_runs ORDER BY id')
              .all() as Array<{ id: string; kind: string }>
          ).map((row) => [row.id, row.kind]),
        );
        expect(runKinds).toEqual({
          'run-api': 'api',
          'run-legacy': 'provider',
          'run-provider': 'provider',
        });

        const sourceIds = Object.fromEntries(
          (
            upgraded.sqlite
              .prepare('SELECT id, source_id FROM evidence ORDER BY id')
              .all() as Array<{ id: string; source_id: string | null }>
          ).map((row) => [row.id, row.source_id]),
        );
        expect(sourceIds).toEqual({
          [ALREADY_PREFIXED_EVIDENCE_ID]: 'comment:tiktok:c-2',
          [COMMENT_EVIDENCE_ID]: 'comment:reddit:c-1',
          [NULL_SOURCE_EVIDENCE_ID]: null,
          [POST_EVIDENCE_ID]: 'reddit:p-1',
          [PREFIX_DECOY_EVIDENCE_ID]: 'reddit:decoy',
        });
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
