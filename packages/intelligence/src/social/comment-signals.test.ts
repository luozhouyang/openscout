import { SocialSignalSchema } from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  computeCommentSignals,
  DEFAULT_MIN_COMMENT_SIGNAL_SAMPLE,
  type CommentSignalComment,
} from './comment-signals.ts';
import { SOCIAL_SIGNAL_VERSION } from './signals.ts';

const WINDOW = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' };
const NOW = '2026-12-12T00:00:00.000Z';

function comment(id: string, text: string, evidenceId?: string): CommentSignalComment {
  return { id, text, evidenceId };
}

function repeated(count: number, text: string, prefix: string): CommentSignalComment[] {
  return Array.from({ length: count }, (_, index) =>
    comment(`${prefix}c${index}`, text, `${prefix}e${index}`),
  );
}

function input(comments: readonly CommentSignalComment[]) {
  return {
    subjectType: 'keyword' as const,
    subjectId: 'kw-1',
    platform: 'reddit' as const,
    window: WINDOW,
    now: NOW,
    comments,
  };
}

describe('computeCommentSignals', () => {
  it('emits a platform-scoped pain point from repeated negative themes', () => {
    const signals = computeCommentSignals({
      subjectType: 'keyword',
      subjectId: 'kw-1',
      platform: 'reddit',
      window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
      now: '2026-12-12T00:00:00.000Z',
      comments: [
        { id: 'c1', evidenceId: 'e1', text: 'The lid is weak and the seal leaks' },
        { id: 'c2', evidenceId: 'e2', text: 'The seal is weak after one week' },
      ],
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]?.signalType).toBe('pain_point');
    expect(signals[0]?.platform).toBe('reddit');
    expect(signals[0]?.evidenceIds.sort()).toEqual(['e1', 'e2']);
    expect(signals[0]?.score).toBeUndefined();
  });

  it('returns no pain point when comments are not grounded in evidence', () => {
    expect(
      computeCommentSignals({
        subjectType: 'keyword',
        subjectId: 'kw-1',
        platform: 'reddit',
        window: { from: '2026-12-01T00:00:00.000Z', to: '2026-12-12T00:00:00.000Z' },
        now: '2026-12-12T00:00:00.000Z',
        comments: [{ id: 'c1', text: 'The lid leaks', evidenceId: undefined }],
      }),
    ).toEqual([]);
  });

  it('is deterministic and produces a schema-valid signal', () => {
    const comments = repeated(10, 'The lid is weak and leaks', 'a');
    const first = computeCommentSignals(input(comments));
    const second = computeCommentSignals(input(comments));

    expect(first).toEqual(second);
    expect(first).toHaveLength(1);
    const [signal] = first;
    expect(signal).toBeDefined();
    if (signal === undefined) {
      return;
    }
    expect(SocialSignalSchema.safeParse(signal).success).toBe(true);
    expect(signal.id).toMatch(/^social-signal-pain-point-[0-9a-f]{16}$/);
    expect(signal.version).toBe(SOCIAL_SIGNAL_VERSION);
    expect(signal.methodology).toBe('repeated negative comment themes; not market-wide prevalence');
    expect(signal.sampleSize).toBe(10);
    expect(signal.confidence).toBeGreaterThanOrEqual(0);
    expect(signal.confidence).toBeLessThanOrEqual(1);
  });

  it('ignores ungrounded comments when counting the sample', () => {
    const comments = [
      ...repeated(3, 'The seal is weak', 'a'),
      comment('u1', 'The seal is weak', undefined),
      comment('u2', 'The lid leaks', ''),
    ];
    const signals = computeCommentSignals(input(comments));

    expect(signals).toHaveLength(1);
    expect(signals[0]?.sampleSize).toBe(3);
  });

  it('returns no pain point when the only repeated themes are positive', () => {
    expect(computeCommentSignals(input(repeated(3, 'The seal is great', 'a')))).toEqual([]);
  });

  it('attaches only the evidence of comments supporting negative themes', () => {
    const signals = computeCommentSignals(
      input([
        ...repeated(3, 'The seal is weak', 'n'),
        ...repeated(3, 'The bottle is great and I love it', 'p'),
      ]),
    );

    expect(signals).toHaveLength(1);
    expect(signals[0]?.evidenceIds).toEqual(['ne0', 'ne1', 'ne2']);
  });

  it('omits the score below the minimum sample size', () => {
    const signals = computeCommentSignals(input(repeated(9, 'The seal is weak', 'a')));

    expect(signals).toHaveLength(1);
    expect(signals[0]?.sampleSize).toBe(9);
    expect(signals[0]?.score).toBeUndefined();
  });

  it('scores the share of grounded comments supporting negative themes', () => {
    const signals = computeCommentSignals(
      input([
        ...repeated(3, 'The clasp is weak', 'n'),
        ...repeated(7, 'The bottle is great and I love it', 'p'),
      ]),
    );

    expect(signals).toHaveLength(1);
    expect(signals[0]?.sampleSize).toBe(10);
    expect(signals[0]?.score).toBe(30);
  });

  it('scores 100 when every grounded comment supports a negative theme', () => {
    const signals = computeCommentSignals(
      input(repeated(DEFAULT_MIN_COMMENT_SIGNAL_SAMPLE, 'The lid is weak', 'a')),
    );

    expect(signals).toHaveLength(1);
    expect(signals[0]?.score).toBe(100);
  });

  it('raises confidence with a larger sample and never exceeds 1', () => {
    const small = computeCommentSignals(input(repeated(3, 'The seal is weak', 's')))[0];
    const large = computeCommentSignals(input(repeated(40, 'The seal is weak', 'l')))[0];

    expect(small).toBeDefined();
    expect(large).toBeDefined();
    expect(large?.confidence).toBeGreaterThan(small?.confidence ?? 0);
    expect(large?.confidence).toBeLessThanOrEqual(1);
  });

  it('unions evidence across multiple negative themes', () => {
    const signals = computeCommentSignals(
      input([
        comment('c1', 'The seal is weak', 'e1'),
        comment('c2', 'The seal is weak', 'e2'),
        comment('c3', 'The lid is broken', 'e3'),
        comment('c4', 'The lid is broken', 'e4'),
      ]),
    );

    expect(signals).toHaveLength(1);
    expect(signals[0]?.evidenceIds).toEqual(['e1', 'e2', 'e3', 'e4']);
  });

  it('honours the minSampleSize option', () => {
    const signals = computeCommentSignals({
      ...input(repeated(3, 'The seal is weak', 'a')),
      minSampleSize: 3,
    });

    expect(signals[0]?.score).toBe(100);
  });

  it('honours a createId override', () => {
    const signals = computeCommentSignals({
      ...input(repeated(2, 'The seal is weak', 'a')),
      createId: (identity) => `custom-${identity.signalType}-${identity.platform}`,
    });

    expect(signals[0]?.id).toBe('custom-pain_point-reddit');
  });

  it('finds a low-frequency negative theme behind many frequent positive themes', () => {
    const positive = Array.from({ length: 21 }, (_, index) => {
      const word = `alpha${String.fromCharCode(97 + index)}`;
      return [
        comment(`p${index}a`, `Great ${word}`, `pe${index}a`),
        comment(`p${index}b`, `Great ${word}`, `pe${index}b`),
      ];
    }).flat();

    const signals = computeCommentSignals(
      input([
        ...positive,
        comment('n1', 'The seal is weak', 'ne1'),
        comment('n2', 'The seal is weak', 'ne2'),
      ]),
    );

    expect(signals).toHaveLength(1);
    expect(signals[0]?.signalType).toBe('pain_point');
    expect(signals[0]?.evidenceIds).toEqual(['ne1', 'ne2']);
  });

  it('returns no pain point for repeated neutral or mixed themes', () => {
    expect(computeCommentSignals(input(repeated(3, 'The parcel arrived today', 'n')))).toEqual([]);
    expect(
      computeCommentSignals(
        input([
          comment('p1', 'The seal is great', 'pe1'),
          comment('p2', 'The seal is weak', 'pe2'),
        ]),
      ),
    ).toEqual([]);
  });

  it('rejects an inverted window', () => {
    expect(() =>
      computeCommentSignals({
        ...input(repeated(2, 'The seal is weak', 'a')),
        window: { from: '2026-12-12T00:00:00.000Z', to: '2026-12-01T00:00:00.000Z' },
      }),
    ).toThrow(TypeError);
  });
});
