import type { ResearchTask, SocialCaptureRunSummary } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  COLLECTION_ROW_LIMIT,
  countByFilter,
  matchesFilter,
  marketplaceRow,
  mergeRows,
  socialRow,
  statusTone,
} from './row-model';

const TASK: ResearchTask = {
  id: 'task-1',
  name: 'ceramic mug',
  status: 'running',
  input: { goal: 'ceramic mug', platforms: ['etsy'], mode: 'search' },
  platforms: ['etsy'],
  progress: 0.4,
  startedAt: '2026-12-13T10:00:00.000Z',
  createdAt: '2026-12-13T10:00:00.000Z',
};

const RUN: SocialCaptureRunSummary = {
  id: 'run-1',
  platform: 'tiktok',
  mode: 'task',
  status: 'completed',
  query: '#ceramicmug',
  subject: { type: 'keyword', id: 'ceramic mug' },
  postCount: 12,
  commentCount: 30,
  errorCount: 1,
  warnings: ['missing metrics'],
  errors: [{ code: 'partial_page', message: 'page 2 blocked' }],
  createdAt: '2026-12-14T09:00:00.000Z',
  completedAt: '2026-12-14T09:10:00.000Z',
};

describe('marketplaceRow', () => {
  it('maps a marketplace task onto the shared row shape', () => {
    const row = marketplaceRow(TASK);

    expect(row).toMatchObject({
      key: 'marketplace:task-1',
      kind: 'marketplace',
      platform: 'etsy',
      target: 'ceramic mug',
      status: 'running',
      progress: 0.4,
      attention: 0,
      createdAt: '2026-12-13T10:00:00.000Z',
      startedAt: '2026-12-13T10:00:00.000Z',
    });
    expect(row.counts).toBeUndefined();
    expect(row.completedAt).toBeUndefined();
  });
});

describe('socialRow', () => {
  it('uses counts instead of progress and sums warnings and errors', () => {
    const row = socialRow(RUN);

    expect(row).toMatchObject({
      key: 'social:run-1',
      kind: 'social',
      platform: 'tiktok',
      target: '#ceramicmug',
      status: 'completed',
      counts: { posts: 12, comments: 30 },
      attention: 2,
      completedAt: '2026-12-14T09:10:00.000Z',
    });
    expect(row.progress).toBeUndefined();
  });

  it('falls back to the subject when the run has no query', () => {
    const row = socialRow({ ...RUN, query: undefined });

    expect(row.target).toBe('keyword ceramic mug');
  });

  it('falls back to the id when the run has neither query nor subject', () => {
    const row = socialRow({ ...RUN, query: undefined, subject: undefined });

    expect(row.target).toBe('run-1');
  });
});

describe('statusTone', () => {
  it('collapses every raw status into one of five tones', () => {
    expect(statusTone('pending')).toBe('neutral');
    expect(statusTone('cancelled')).toBe('neutral');
    expect(statusTone('running')).toBe('progress');
    expect(statusTone('waiting_for_browser')).toBe('attention');
    expect(statusTone('paused')).toBe('attention');
    expect(statusTone('partial')).toBe('attention');
    expect(statusTone('completed')).toBe('success');
    expect(statusTone('failed')).toBe('danger');
  });
});

describe('mergeRows', () => {
  it('sorts both kinds newest first', () => {
    const { rows } = mergeRows([TASK], [RUN]);

    expect(rows.map((row) => row.key)).toEqual(['social:run-1', 'marketplace:task-1']);
  });

  it('truncates to the limit and reports it', () => {
    const tasks = [0, 1, 2].map((index) => ({
      ...TASK,
      id: `task-${index}`,
      createdAt: `2026-12-1${index}T00:00:00.000Z`,
    }));

    const { rows, truncated } = mergeRows(tasks, [], 2);

    expect(rows).toHaveLength(2);
    expect(rows[0]?.key).toBe('marketplace:task-2');
    expect(truncated).toBe(true);
    expect(mergeRows(tasks, []).rows).toHaveLength(3);
    expect(mergeRows(tasks, []).truncated).toBe(false);
    expect(COLLECTION_ROW_LIMIT).toBe(50);
  });
});

describe('filters', () => {
  const rows = mergeRows([TASK, { ...TASK, id: 'task-2', status: 'completed' }], [RUN]).rows;

  it('treats pending, running, waiting and paused as running', () => {
    expect(matchesFilter(rows[0]!, 'running')).toBe(false);
    expect(countByFilter(rows)).toEqual({ all: 3, running: 1, marketplace: 2, social: 1 });
  });

  it('filters by kind', () => {
    expect(rows.filter((row) => matchesFilter(row, 'marketplace'))).toHaveLength(2);
    expect(rows.filter((row) => matchesFilter(row, 'social'))).toHaveLength(1);
    expect(rows.filter((row) => matchesFilter(row, 'all'))).toHaveLength(3);
  });
});
