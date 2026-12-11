import {
  SocialSignalSchema,
  type SocialPlatform,
  type SocialPost,
  type SocialSignal,
  type SocialSignalType,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import type { SocialMetricSnapshot } from './metrics.ts';
import {
  computeSocialSignals,
  createSocialSignalId,
  DEFAULT_MIN_SIGNAL_SAMPLE,
  SOCIAL_SIGNAL_VERSION,
} from './signals.ts';

const WINDOW = { from: '2026-12-01T00:00:00.000Z', to: '2026-12-10T00:00:00.000Z' };
const NOW = '2026-12-11T00:00:00.000Z';

function post(
  id: string,
  platform: SocialPlatform = 'tiktok',
  overrides: Partial<SocialPost> = {},
): SocialPost {
  return {
    id,
    platform,
    externalId: id,
    kind: 'video',
    url: `https://example.com/post/${id}`,
    hashtags: [],
    mentions: [],
    media: [],
    productLinks: [],
    engagement: {},
    provenance: {
      accessMethod: 'user-assisted',
      collectedAt: '2026-12-10T00:00:00.000Z',
    },
    qualityFlags: [],
    attributes: {},
    ...overrides,
  };
}

function authoredPost(
  id: string,
  authorId: string,
  platform: SocialPlatform = 'tiktok',
): SocialPost {
  return post(id, platform, { author: { platform, externalId: authorId } });
}

function snapshot(postId: string, observedAt: string, likeCount: number): SocialMetricSnapshot {
  return { postId, observedAt, engagement: { likeCount } };
}

function byType(signals: readonly SocialSignal[], signalType: SocialSignalType): SocialSignal[] {
  return signals.filter((signal) => signal.signalType === signalType);
}

function one(signals: readonly SocialSignal[], signalType: SocialSignalType): SocialSignal {
  const matches = byType(signals, signalType);
  expect(matches).toHaveLength(1);
  const [signal] = matches;
  if (signal === undefined) {
    throw new Error(`missing ${signalType} signal`);
  }
  return signal;
}

describe('createSocialSignalId', () => {
  it('is deterministic and includes every identity field', () => {
    const base = {
      subjectType: 'listing' as const,
      subjectId: 'listing-1',
      platform: 'tiktok' as const,
      signalType: 'demand' as const,
      version: SOCIAL_SIGNAL_VERSION,
      window: WINDOW,
    };

    expect(createSocialSignalId(base)).toBe(createSocialSignalId({ ...base }));
    expect(createSocialSignalId(base)).toMatch(/^social-signal-demand-[0-9a-f]{16}$/);

    const changed = [
      { ...base, subjectId: 'listing-2' },
      { ...base, platform: 'pinterest' as const },
      { ...base, signalType: 'viral_momentum' as const },
      { ...base, version: 'social-signal-v2' },
      { ...base, window: { from: '2026-11-01T00:00:00.000Z', to: WINDOW.to } },
    ];
    for (const identity of changed) {
      expect(createSocialSignalId(identity)).not.toBe(createSocialSignalId(base));
    }
  });
});

describe('computeSocialSignals', () => {
  it('returns no signals for an empty sample', () => {
    expect(
      computeSocialSignals({
        subjectType: 'listing',
        subjectId: 'listing-1',
        posts: [],
        window: WINDOW,
        now: NOW,
      }),
    ).toEqual([]);
  });

  it('is deterministic for the same input', () => {
    const posts = Array.from({ length: 10 }, (_, index) => authoredPost(`p${index}`, `a${index}`));
    const input = {
      subjectType: 'listing' as const,
      subjectId: 'listing-1',
      posts,
      window: WINDOW,
      now: NOW,
    };

    expect(computeSocialSignals(input)).toEqual(computeSocialSignals(input));
  });

  it('accepts an id factory and uses it for every signal', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('p1')],
      window: WINDOW,
      now: NOW,
      createId: (identity) => `test-${identity.signalType}`,
    });

    expect(signals.map((signal) => signal.id)).toEqual(['test-demand']);
  });

  it('omits the score below the sample threshold but keeps the signal', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('p1'), post('p2'), post('p3')],
      window: WINDOW,
      now: NOW,
    });

    expect(signals).toHaveLength(1);
    const demand = one(signals, 'demand');
    expect(demand.score).toBeUndefined();
    expect(demand.sampleSize).toBe(3);
    expect(demand.confidence).toBeGreaterThan(0);
    expect(demand.confidence).toBeLessThan(1);
    expect(demand.window).toEqual(WINDOW);
    expect(demand.methodology.length).toBeGreaterThan(0);
    expect(demand.version).toBe(SOCIAL_SIGNAL_VERSION);
    expect(demand.computedAt).toBe(NOW);
  });

  it('scores demand and creator attention once the sample threshold is met', () => {
    const posts = Array.from({ length: DEFAULT_MIN_SIGNAL_SAMPLE }, (_, index) =>
      authoredPost(`p${index}`, `a${index}`),
    );

    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts,
      window: WINDOW,
      now: NOW,
    });

    const demand = one(signals, 'demand');
    expect(demand.score).toBeDefined();
    expect(demand.score).toBeGreaterThan(0);
    expect(demand.score).toBeLessThanOrEqual(100);
    expect(demand.sampleSize).toBe(posts.length);

    const creator = one(signals, 'creator_attention');
    expect(creator.score).toBe(100);
    expect(creator.sampleSize).toBe(posts.length);
  });

  it('omits creator attention when no author is known', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('p1'), post('p2')],
      window: WINDOW,
      now: NOW,
    });

    expect(byType(signals, 'creator_attention')).toEqual([]);
  });

  it('scores viral momentum from platform-native engagement growth', () => {
    const posts = Array.from({ length: 10 }, (_, index) => post(`p${index}`));
    const snapshots = posts.flatMap((entry) => [
      snapshot(entry.id, '2026-12-02T00:00:00.000Z', 100),
      snapshot(entry.id, '2026-12-02T01:00:00.000Z', 200),
    ]);

    const growth = one(
      computeSocialSignals({
        subjectType: 'listing',
        subjectId: 'listing-1',
        posts,
        snapshots,
        window: WINDOW,
        now: NOW,
      }),
      'viral_momentum',
    );
    expect(growth.score).toBe(100);
    expect(growth.sampleSize).toBe(10);

    const flat = one(
      computeSocialSignals({
        subjectType: 'listing',
        subjectId: 'listing-1',
        posts,
        snapshots: posts.flatMap((entry) => [
          snapshot(entry.id, '2026-12-02T00:00:00.000Z', 100),
          snapshot(entry.id, '2026-12-02T01:00:00.000Z', 100),
        ]),
        window: WINDOW,
        now: NOW,
      }),
      'viral_momentum',
    );
    expect(flat.score).toBe(50);

    const decline = one(
      computeSocialSignals({
        subjectType: 'listing',
        subjectId: 'listing-1',
        posts,
        snapshots: posts.flatMap((entry) => [
          snapshot(entry.id, '2026-12-02T00:00:00.000Z', 100),
          snapshot(entry.id, '2026-12-02T01:00:00.000Z', 20),
        ]),
        window: WINDOW,
        now: NOW,
      }),
      'viral_momentum',
    );
    expect(decline.score).toBe(0);
  });

  it('omits momentum without two snapshots and withholds its score below the sample threshold', () => {
    const single = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('p1'), post('p2')],
      snapshots: [
        snapshot('p1', '2026-12-02T00:00:00.000Z', 10),
        snapshot('p2', '2026-12-02T00:00:00.000Z', 10),
      ],
      window: WINDOW,
      now: NOW,
    });
    expect(byType(single, 'viral_momentum')).toEqual([]);

    const twoPosts = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('p1'), post('p2')],
      snapshots: [
        snapshot('p1', '2026-12-02T00:00:00.000Z', 10),
        snapshot('p1', '2026-12-02T01:00:00.000Z', 20),
        snapshot('p2', '2026-12-02T00:00:00.000Z', 10),
        snapshot('p2', '2026-12-02T01:00:00.000Z', 20),
      ],
      window: WINDOW,
      now: NOW,
    });
    const momentum = one(twoPosts, 'viral_momentum');
    expect(momentum.sampleSize).toBe(2);
    expect(momentum.score).toBeUndefined();
  });

  it('never aggregates raw counters across platforms', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('t1', 'tiktok'), post('t2', 'tiktok'), post('p1', 'pinterest')],
      window: WINDOW,
      now: NOW,
      minSampleSize: 2,
    });

    const demand = byType(signals, 'demand');
    expect(demand).toHaveLength(2);
    expect(demand.map((signal) => [signal.platform, signal.sampleSize])).toEqual([
      ['pinterest', 1],
      ['tiktok', 2],
    ]);
    expect(demand.every((signal) => signal.platform !== '*')).toBe(true);
    expect(demand.reduce((total, signal) => total + signal.sampleSize, 0)).toBe(3);
  });

  it('attaches evidence per contributing post and keeps it sorted', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [authoredPost('p2', 'a1'), authoredPost('p1', 'a2')],
      evidenceByPostId: { p1: 'e1', p2: 'e2' },
      evidenceIds: ['e0', 'e2'],
      window: WINDOW,
      now: NOW,
      minSampleSize: 2,
    });

    for (const signal of signals) {
      expect(signal.evidenceIds).toEqual(['e0', 'e1', 'e2']);
    }
    expect(signals).toHaveLength(2);
  });

  it('deduplicates repeated post ids', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [post('p1'), post('p1')],
      window: WINDOW,
      now: NOW,
    });

    expect(one(signals, 'demand').sampleSize).toBe(1);
  });

  it('orders signals by platform, then signal type', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: [
        authoredPost('t1', 'a1', 'tiktok'),
        authoredPost('p1', 'a2', 'pinterest'),
        authoredPost('t2', 'a3', 'tiktok'),
      ],
      snapshots: [
        snapshot('t1', '2026-12-02T00:00:00.000Z', 10),
        snapshot('t1', '2026-12-02T01:00:00.000Z', 20),
        snapshot('t2', '2026-12-02T00:00:00.000Z', 10),
        snapshot('t2', '2026-12-02T01:00:00.000Z', 20),
      ],
      window: WINDOW,
      now: NOW,
      minSampleSize: 2,
    });

    expect(signals.map((signal) => [signal.platform, signal.signalType])).toEqual([
      ['pinterest', 'demand'],
      ['pinterest', 'creator_attention'],
      ['tiktok', 'demand'],
      ['tiktok', 'creator_attention'],
      ['tiktok', 'viral_momentum'],
    ]);
  });

  it('produces signals that satisfy the shared contract', () => {
    const signals = computeSocialSignals({
      subjectType: 'listing',
      subjectId: 'listing-1',
      posts: Array.from({ length: 10 }, (_, index) => authoredPost(`p${index}`, `a${index}`)),
      window: WINDOW,
      now: NOW,
    });

    expect(signals.length).toBeGreaterThan(0);
    for (const signal of signals) {
      expect(() => SocialSignalSchema.parse(signal)).not.toThrow();
    }
  });

  it('rejects an empty subject id and invalid windows', () => {
    const base = {
      subjectType: 'listing' as const,
      subjectId: 'listing-1',
      posts: [post('p1')],
      window: WINDOW,
      now: NOW,
    };

    expect(() => computeSocialSignals({ ...base, subjectId: '  ' })).toThrow(TypeError);
    expect(() =>
      computeSocialSignals({ ...base, window: { ...WINDOW, from: 'not-a-date' } }),
    ).toThrow(TypeError);
    expect(() =>
      computeSocialSignals({
        ...base,
        window: { from: '2026-12-11T00:00:00.000Z', to: '2026-12-10T00:00:00.000Z' },
      }),
    ).toThrow(TypeError);
    expect(() => computeSocialSignals({ ...base, now: 'not-a-date' })).toThrow(TypeError);
  });
});
