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
      expect(entry.tag.startsWith(`${String(index).padStart(4, '0')}_`)).toBe(true);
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

  it('migrates research tasks, steps and events into generic task jobs when upgrading from before 0022', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'database-migrations-'));
    const legacyFolder = join(directory, 'legacy-migrations');
    const databasePath = join(directory, 'db.sqlite');

    try {
      const journal = await readJournal();
      const migrationIndex = journal.entries.findIndex(
        (entry) => entry.tag === '0022_generic_task_jobs',
      );
      expect(migrationIndex).toBeGreaterThan(0);
      const legacyEntries = journal.entries.slice(0, migrationIndex);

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
        expect(migrationCount(old)).toBe(legacyEntries.length);

        const insertTask = old.sqlite.prepare(
          `INSERT INTO research_tasks (
            id, run_id, name, status, input_json, platforms_json, progress,
            started_at, completed_at, last_failure_json, last_stage,
            last_progress_message, last_activity_at, next_attempt_at,
            attempt_count, lease_owner, lease_expires_at, heartbeat_at, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        insertTask.run(
          'task-legacy',
          'run-"legacy"',
          'Legacy wall art',
          'blocked',
          JSON.stringify({ goal: 'Wall art', platforms: ['etsy'], mode: 'search' }),
          JSON.stringify(['etsy', 'amazon']),
          0.25,
          '2026-12-01T00:00:00.000Z',
          null,
          JSON.stringify({ code: 'CAPTCHA', kind: 'needs_user', message: 'Solve it' }),
          'collect',
          'Waiting for captcha',
          '2026-12-01T00:05:00.000Z',
          '2026-12-01T00:10:00.000Z',
          2,
          'worker-1',
          '2026-12-01T00:15:00.000Z',
          '2026-12-01T00:04:00.000Z',
          '2026-12-01T00:00:00.000Z',
        );
        insertTask.run(
          'task-quick',
          null,
          'Quick check',
          'completed',
          JSON.stringify({ goal: 'Quick', platforms: [] }),
          JSON.stringify([]),
          1,
          '2026-12-02T00:00:00.000Z',
          '2026-12-02T00:01:00.000Z',
          null,
          null,
          null,
          null,
          null,
          0,
          null,
          null,
          null,
          '2026-12-02T00:00:00.000Z',
        );

        old.sqlite
          .prepare(
            `INSERT INTO research_task_steps (
              id, task_id, name, status, input_json, output_json, started_at, completed_at,
              error, error_code, failure_json, retry_count, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            'step-legacy',
            'task-legacy',
            'etsy',
            'failed',
            JSON.stringify({ page: 1 }),
            JSON.stringify({ count: 0 }),
            '2026-12-01T00:00:01.000Z',
            '2026-12-01T00:00:02.000Z',
            'Captcha blocked',
            'CAPTCHA',
            JSON.stringify({ code: 'CAPTCHA', retryable: false }),
            3,
            '2026-12-01T00:00:00.000Z',
          );

        old.sqlite
          .prepare(
            `INSERT INTO research_task_events (
              id, task_id, attempt_id, at, level, type, code, message, stage, page_index, url,
              data_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            'event-legacy',
            'task-legacy',
            'attempt-2',
            '2026-12-01T00:04:00.000Z',
            'warn',
            'progress',
            'CAPTCHA',
            'Waiting for captcha',
            'collect',
            1,
            'https://etsy.com/search?q=wall',
            JSON.stringify({ attempt: 2 }),
          );

        expect(migrationCount(old)).toBe(legacyEntries.length);
      } finally {
        old.close();
      }

      const upgraded = createDatabase({ path: databasePath, runMigrations: true });
      try {
        expect(migrationCount(upgraded)).toBe(journal.entries.length);

        const jobs = upgraded.sqlite
          .prepare('SELECT * FROM task_jobs ORDER BY id')
          .all() as Array<Record<string, unknown>>;
        expect(jobs).toHaveLength(2);

        const legacyJob = jobs[0] as Record<string, unknown>;
        expect(legacyJob['id']).toBe('task-legacy');
        expect(legacyJob['kind']).toBe('research.collection');
        expect(legacyJob['name']).toBe('Legacy wall art');
        expect(legacyJob['status']).toBe('blocked');
        expect(legacyJob['progress']).toBe(0.25);
        expect(legacyJob['last_stage']).toBe('collect');
        expect(legacyJob['last_progress_message']).toBe('Waiting for captcha');
        expect(legacyJob['last_activity_at']).toBe('2026-12-01T00:05:00.000Z');
        expect(legacyJob['next_attempt_at']).toBe('2026-12-01T00:10:00.000Z');
        expect(legacyJob['attempt_count']).toBe(2);
        expect(legacyJob['lease_owner']).toBe('worker-1');
        expect(legacyJob['lease_expires_at']).toBe('2026-12-01T00:15:00.000Z');
        expect(legacyJob['heartbeat_at']).toBe('2026-12-01T00:04:00.000Z');
        expect(JSON.parse(String(legacyJob['last_failure_json']))).toEqual({
          code: 'CAPTCHA',
          kind: 'needs_user',
          message: 'Solve it',
        });
        expect(JSON.parse(String(legacyJob['payload_json']))).toEqual({
          input: { goal: 'Wall art', platforms: ['etsy'], mode: 'search' },
          platforms: ['etsy', 'amazon'],
          runId: 'run-"legacy"',
        });

        const quickJob = jobs[1] as Record<string, unknown>;
        expect(quickJob['id']).toBe('task-quick');
        expect(quickJob['kind']).toBe('research.collection');
        expect(JSON.parse(String(quickJob['payload_json']))).toEqual({
          input: { goal: 'Quick', platforms: [] },
          platforms: [],
          runId: null,
        });

        const steps = upgraded.sqlite
          .prepare('SELECT * FROM task_job_steps ORDER BY id')
          .all() as Array<Record<string, unknown>>;
        expect(steps).toHaveLength(1);
        expect(steps[0]).toMatchObject({
          id: 'step-legacy',
          job_id: 'task-legacy',
          name: 'etsy',
          status: 'failed',
          error: 'Captcha blocked',
          error_code: 'CAPTCHA',
          retry_count: 3,
          created_at: '2026-12-01T00:00:00.000Z',
        });
        expect(JSON.parse(String(steps[0]?.['input_json']))).toEqual({ page: 1 });
        expect(JSON.parse(String(steps[0]?.['output_json']))).toEqual({ count: 0 });
        expect(JSON.parse(String(steps[0]?.['failure_json']))).toEqual({
          code: 'CAPTCHA',
          retryable: false,
        });

        const events = upgraded.sqlite
          .prepare('SELECT * FROM task_job_events ORDER BY id')
          .all() as Array<Record<string, unknown>>;
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({
          id: 'event-legacy',
          job_id: 'task-legacy',
          attempt_id: 'attempt-2',
          at: '2026-12-01T00:04:00.000Z',
          level: 'warn',
          type: 'progress',
          code: 'CAPTCHA',
          message: 'Waiting for captcha',
          stage: 'collect',
          page_index: 1,
          url: 'https://etsy.com/search?q=wall',
        });
        expect(JSON.parse(String(events[0]?.['data_json']))).toEqual({ attempt: 2 });

        const legacyTables = upgraded.sqlite
          .prepare(
            `SELECT name FROM sqlite_master
             WHERE type = 'table' AND name IN ('research_tasks', 'research_task_steps', 'research_task_events')
             ORDER BY name`,
          )
          .all();
        expect(legacyTables).toEqual([]);
      } finally {
        upgraded.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
