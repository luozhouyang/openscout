import {
  SocialCaptureBatchPayloadSchema,
  type SocialCaptureBatchPayload,
  type SocialCaptureComment,
  type SocialCaptureRecord,
  type SocialCaptureSubject,
  type SocialPlatform,
} from '@product-scout/contracts';
import { describe, expect, it } from 'vitest';

import {
  createSocialSessionController,
  type SocialSessionCaps,
  type SocialSessionController,
  type SocialSessionExpansionResult,
  type SocialSessionScroll,
  type SocialSessionScrollStep,
  type SocialSessionStepResult,
} from './session-controller.ts';

const NOW = '2026-12-12T10:00:00.000Z';
const PAGE_URL = 'https://www.reddit.com/r/mugs/';
const DETAIL_URL = 'https://www.reddit.com/r/mugs/comments/post-1/';
const SUBJECT: SocialCaptureSubject = { type: 'keyword', id: 'keyword-1' };

function provenance(): SocialCaptureRecord['provenance'] {
  return {
    accessMethod: 'user-assisted',
    provider: 'chrome-extension',
    sourceUrl: PAGE_URL,
    capturedAt: NOW,
  };
}

function post(externalId: string, platform: SocialPlatform = 'reddit'): SocialCaptureRecord {
  return {
    schemaVersion: 1,
    captureId: `capture-${externalId}`,
    platform,
    externalId,
    kind: 'post',
    url: `https://www.reddit.com/r/mugs/comments/${externalId}/`,
    title: `Mug ${externalId}`,
    provenance: provenance(),
  };
}

function posts(count: number, start = 1): SocialCaptureRecord[] {
  return Array.from({ length: count }, (_, index) => post(`post-${start + index}`));
}

function comment(
  postExternalId: string,
  externalId: string,
  platform: SocialPlatform = 'reddit',
): SocialCaptureComment {
  return {
    schemaVersion: 1,
    captureId: `capture-${externalId}`,
    platform,
    postExternalId,
    externalId,
    text: `Comment ${externalId}`,
    provenance: provenance(),
  };
}

function step(overrides: SocialSessionStepResult = {}): SocialSessionStepResult {
  return {
    outcome: 'items',
    pageUrl: PAGE_URL,
    pageKind: 'search',
    ...overrides,
  };
}

function emptyStep(overrides: SocialSessionStepResult = {}): SocialSessionStepResult {
  return step({ outcome: 'empty', ...overrides });
}

interface ScriptedScroll extends SocialSessionScroll {
  calls(): number;
}

function scriptedScroll(steps: readonly SocialSessionScrollStep[]): ScriptedScroll {
  let index = 0;
  let calls = 0;
  return {
    async step(): Promise<SocialSessionScrollStep> {
      calls += 1;
      const value = steps[Math.min(index, steps.length - 1)] ?? 'empty';
      index += 1;
      return value;
    },
    pauseForUserInput: () => undefined,
    isPaused: () => false,
    calls: () => calls,
  };
}

interface HarnessOptions {
  scroll?: SocialSessionScroll;
  expandComments?: () =>
    | SocialSessionExpansionResult
    | void
    | Promise<SocialSessionExpansionResult | void>;
  caps?: Partial<SocialSessionCaps>;
  platform?: SocialPlatform;
  currentPageUrl?: () => string;
  emit?: (payload: SocialCaptureBatchPayload) => void | Promise<void>;
}

interface Harness {
  controller: SocialSessionController;
  batches: SocialCaptureBatchPayload[];
}

function harness(options: HarnessOptions = {}): Harness {
  const batches: SocialCaptureBatchPayload[] = [];
  let batchCounter = 0;
  const controller = createSocialSessionController({
    scroll: options.scroll ?? scriptedScroll(['empty', 'empty']),
    ...(options.expandComments === undefined ? {} : { expandComments: options.expandComments }),
    ...(options.caps === undefined ? {} : { caps: options.caps }),
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.currentPageUrl === undefined ? {} : { currentPageUrl: options.currentPageUrl }),
    emit:
      options.emit ??
      ((payload) => {
        batches.push(payload);
      }),
    now: () => NOW,
    createSessionId: () => 'session-1',
    createBatchId: () => {
      batchCounter += 1;
      return `batch-${batchCounter}`;
    },
  });
  return { controller, batches };
}

function expectValidBatch(payload: SocialCaptureBatchPayload | undefined): void {
  expect(payload).toBeDefined();
  expect(SocialCaptureBatchPayloadSchema.safeParse(payload).success).toBe(true);
}

describe('createSocialSessionController caps', () => {
  it('stops after two consecutive empty steps and emits one validated done batch', async () => {
    const scroll = scriptedScroll([
      step({ posts: posts(5, 1) }),
      step({ posts: posts(5, 6) }),
      emptyStep(),
      emptyStep(),
    ]);
    const { controller, batches } = harness({ scroll });

    await controller.start(SUBJECT);

    expect(scroll.calls()).toBe(4);
    expect(controller.state()).toMatchObject({
      status: 'stopped',
      sessionId: 'session-1',
      platform: 'reddit',
      posts: 10,
      comments: 0,
      steps: 4,
      commentSteps: 0,
      stopReason: 'no-new-items',
      paused: false,
    });

    expect(batches).toHaveLength(1);
    const batch = batches[0];
    expectValidBatch(batch);
    expect(batch).toMatchObject({
      batchId: 'batch-1',
      sessionId: 'session-1',
      platform: 'reddit',
      mode: 'session',
      batchIndex: 0,
      done: true,
      warnings: [],
      capturedAt: NOW,
      pageUrl: PAGE_URL,
      progress: { posts: 10, comments: 0, pages: 4 },
      session: { subject: SUBJECT },
    });
    expect(batch?.records.map((record) => record.externalId)).toEqual([
      'post-1',
      'post-2',
      'post-3',
      'post-4',
      'post-5',
      'post-6',
      'post-7',
      'post-8',
      'post-9',
      'post-10',
    ]);
    expect(batch?.comments).toEqual([]);
    expect(batch).not.toHaveProperty('taskId');
  });

  it('stops at exactly 100 new posts and clamps a raised cap', async () => {
    const scroll = scriptedScroll([step({ posts: posts(101) }), emptyStep(), emptyStep()]);
    const { controller, batches } = harness({ scroll, caps: { maxPosts: 1_000 } });

    await controller.start(SUBJECT);

    expect(scroll.calls()).toBe(1);
    expect(controller.state()).toMatchObject({
      status: 'stopped',
      posts: 100,
      steps: 1,
      stopReason: 'posts-cap',
    });
    expect(batches).toHaveLength(1);
    expectValidBatch(batches[0]);
    expect(batches[0]?.records).toHaveLength(100);
    expect(batches[0]?.progress).toEqual({ posts: 100, comments: 0, pages: 1 });
  });

  it('stops at 20 scroll steps', async () => {
    const steps = Array.from({ length: 25 }, (_, index) =>
      step({ posts: [post(`post-${index + 1}`)] }),
    );
    const { controller, batches } = harness({ scroll: scriptedScroll(steps) });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({
      status: 'stopped',
      posts: 20,
      steps: 20,
      stopReason: 'steps-cap',
    });
    expect(batches).toHaveLength(1);
    expectValidBatch(batches[0]);
    expect(batches[0]?.records).toHaveLength(20);
  });

  it('rejects non-positive caps without starting', async () => {
    const { controller, batches } = harness({ scroll: scriptedScroll(['empty']) });

    await expect(controller.start(SUBJECT, { maxPosts: 0 })).rejects.toThrow(RangeError);
    expect(controller.state().status).toBe('idle');
    expect(batches).toEqual([]);
  });

  it('trusts an items outcome even before the normalizer exposes records', async () => {
    const scroll = scriptedScroll(['items', 'items', 'empty', 'empty']);
    const { controller, batches } = harness({ scroll, platform: 'reddit' });

    await controller.start(SUBJECT);

    expect(scroll.calls()).toBe(4);
    expect(controller.state()).toMatchObject({
      posts: 0,
      steps: 4,
      stopReason: 'no-new-items',
    });
    expect(batches).toHaveLength(1);
    expectValidBatch(batches[0]);
  });

  it('starts only once', async () => {
    const scroll = scriptedScroll([emptyStep(), emptyStep()]);
    const { controller, batches } = harness({ scroll, platform: 'reddit' });

    await Promise.all([controller.start(SUBJECT), controller.start(SUBJECT)]);

    expect(scroll.calls()).toBe(2);
    expect(batches).toHaveLength(1);
  });
});

describe('createSocialSessionController comments', () => {
  it('stops at the session comment cap', async () => {
    const comments = [
      comment('post-1', 'comment-1'),
      comment('post-2', 'comment-2'),
      comment('post-3', 'comment-3'),
      comment('post-4', 'comment-4'),
      comment('post-5', 'comment-5'),
      comment('post-6', 'comment-6'),
    ];
    const scroll = scriptedScroll([step({ comments }), emptyStep(), emptyStep()]);
    const { controller, batches } = harness({ scroll, caps: { maxComments: 5 } });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({
      status: 'stopped',
      comments: 5,
      steps: 1,
      stopReason: 'comments-cap',
    });
    expect(batches).toHaveLength(1);
    expectValidBatch(batches[0]);
    expect(batches[0]?.comments?.map((value) => value.externalId)).toEqual([
      'comment-1',
      'comment-2',
      'comment-3',
      'comment-4',
      'comment-5',
    ]);
  });

  it('caps comments per post without stopping the session', async () => {
    const scroll = scriptedScroll([
      step({
        comments: [
          comment('post-1', 'comment-1'),
          comment('post-1', 'comment-2'),
          comment('post-1', 'comment-3'),
        ],
      }),
      emptyStep(),
      emptyStep(),
    ]);
    const { controller, batches } = harness({ scroll, caps: { maxCommentsPerPost: 2 } });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({
      posts: 0,
      comments: 2,
      stopReason: 'no-new-items',
    });
    expect(batches[0]?.comments).toHaveLength(2);
  });

  it('dedupes comments by platform and external id across steps', async () => {
    const first = comment('post-1', 'comment-1');
    const second = comment('post-2', 'comment-2');
    const scroll = scriptedScroll([
      step({ comments: [first, second] }),
      step({ comments: [second, comment('post-3', 'comment-3')] }),
      emptyStep(),
      emptyStep(),
    ]);
    const { controller, batches } = harness({ scroll });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({ comments: 3, stopReason: 'no-new-items' });
    expect(batches[0]?.comments?.map((value) => value.externalId)).toEqual([
      'comment-1',
      'comment-2',
      'comment-3',
    ]);
  });

  it('expands comments only on a detail page', async () => {
    let expanded = 0;
    const expandComments = async (): Promise<SocialSessionExpansionResult> => {
      expanded += 1;
      return {
        comments: [comment('post-1', `comment-${expanded}`)],
        pageUrl: PAGE_URL,
        pageKind: 'detail',
      };
    };
    const scroll = scriptedScroll([
      step({ posts: [post('post-1')] }),
      step({ pageKind: 'detail', posts: [post('post-2')] }),
      emptyStep(),
      emptyStep(),
    ]);
    const { controller, batches } = harness({
      scroll,
      expandComments,
      platform: 'reddit',
    });

    await controller.start(SUBJECT);

    expect(expanded).toBe(1);
    expect(controller.state()).toMatchObject({
      posts: 2,
      comments: 1,
      commentSteps: 1,
      stopReason: 'no-new-items',
    });
    expect(batches[0]?.comments).toHaveLength(1);
  });

  it('stops expanding comments at 20 expansion steps', async () => {
    let expanded = 0;
    const expandComments = async (): Promise<SocialSessionExpansionResult> => {
      expanded += 1;
      return { comments: [comment('post-1', `comment-${expanded}`)] };
    };
    const scroll = scriptedScroll(Array.from({ length: 20 }, () => step({ pageKind: 'detail' })));
    const { controller, batches } = harness({ scroll, expandComments });

    await controller.start(SUBJECT);

    expect(expanded).toBe(20);
    expect(controller.state()).toMatchObject({
      comments: 20,
      commentSteps: 20,
      steps: 20,
      stopReason: 'steps-cap',
    });
    expect(batches[0]?.comments).toHaveLength(20);
  });
});

describe('createSocialSessionController stop reasons', () => {
  it('stops on user request without accepting a late scroll result', async () => {
    let release!: (value: SocialSessionScrollStep) => void;
    let calls = 0;
    const scroll: SocialSessionScroll = {
      step: () => {
        calls += 1;
        return new Promise<SocialSessionScrollStep>((resolve) => {
          release = resolve;
        });
      },
      pauseForUserInput: () => undefined,
      isPaused: () => false,
    };
    const { controller, batches } = harness({ scroll, platform: 'reddit' });

    const running = controller.start(SUBJECT);
    expect(calls).toBe(1);
    controller.stop();
    release(step({ posts: [post('late')] }));
    await running;

    expect(controller.state()).toMatchObject({
      status: 'stopped',
      posts: 0,
      comments: 0,
      steps: 0,
      stopReason: 'user-stop',
    });
    expect(batches).toHaveLength(1);
    expectValidBatch(batches[0]);
    expect(batches[0]).toMatchObject({ platform: 'reddit', done: true, records: [] });
  });

  it('stops when the page navigates away before accepting records', async () => {
    const scroll = scriptedScroll([
      step({ posts: [post('post-1')], pageUrl: DETAIL_URL, pageKind: 'detail' }),
      emptyStep(),
    ]);
    const { controller, batches } = harness({
      scroll,
      platform: 'reddit',
      currentPageUrl: () => PAGE_URL,
    });

    await controller.start(SUBJECT);

    expect(scroll.calls()).toBe(1);
    expect(controller.state()).toMatchObject({
      status: 'stopped',
      posts: 0,
      steps: 1,
      stopReason: 'navigation',
    });
    expect(batches[0]).toMatchObject({ records: [], done: true });
    expect(batches[0]).not.toHaveProperty('pageUrl');
  });

  it('stops on an explicit anti-bot signal without accepting records', async () => {
    const scroll = scriptedScroll([
      step({
        posts: [post('post-1')],
        antiBot: { code: 'CAPTCHA', message: 'Prove you are human' },
      }),
      emptyStep(),
    ]);
    const { controller, batches } = harness({ scroll, platform: 'reddit' });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({
      status: 'stopped',
      posts: 0,
      steps: 1,
      stopReason: 'anti-bot',
      errorCode: 'CAPTCHA',
      message: 'Prove you are human',
    });
    expect(batches[0]).toMatchObject({ records: [], done: true });
  });

  it('maps an anti-bot error thrown by the page to a stable stop', async () => {
    const error = Object.assign(new Error('Too many requests'), { code: 'RATE_LIMITED' });
    const scroll: SocialSessionScroll = {
      step: () => Promise.reject(error),
      pauseForUserInput: () => undefined,
      isPaused: () => false,
    };
    const { controller } = harness({ scroll, platform: 'reddit' });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({
      status: 'stopped',
      stopReason: 'anti-bot',
      errorCode: 'RATE_LIMITED',
      message: 'Too many requests',
    });
  });

  it('stops on an unexpected scroll error', async () => {
    const scroll: SocialSessionScroll = {
      step: () => Promise.reject(new Error('network down')),
      pauseForUserInput: () => undefined,
      isPaused: () => false,
    };
    const { controller, batches } = harness({ scroll, platform: 'reddit' });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({
      status: 'stopped',
      stopReason: 'error',
      errorCode: 'SESSION_FAILED',
      message: 'network down',
    });
    expect(batches).toHaveLength(1);
    expectValidBatch(batches[0]);
  });

  it('reports the five-second user pause in state without scrolling', async () => {
    const scroll: SocialSessionScroll = {
      step: async () => 'empty',
      pauseForUserInput: () => undefined,
      isPaused: () => true,
    };
    const { controller } = harness({ scroll, platform: 'reddit' });

    await controller.start(SUBJECT);

    expect(controller.state().paused).toBe(true);
  });
});

describe('createSocialSessionController batching', () => {
  it('awaits an asynchronous emit exactly once', async () => {
    const batches: SocialCaptureBatchPayload[] = [];
    const { controller } = harness({
      scroll: scriptedScroll([step({ posts: [post('post-1')] }), emptyStep(), emptyStep()]),
      emit: async (payload) => {
        await Promise.resolve();
        batches.push(payload);
      },
    });

    await controller.start(SUBJECT);

    expect(batches).toHaveLength(1);
    expect(batches[0]?.records).toHaveLength(1);
  });

  it('surfaces a failed emit instead of throwing from start', async () => {
    const { controller } = harness({
      scroll: scriptedScroll([step({ posts: [post('post-1')] }), emptyStep(), emptyStep()]),
      emit: () => Promise.reject(new Error('channel closed')),
    });

    await expect(controller.start(SUBJECT)).resolves.toBeUndefined();
    expect(controller.state()).toMatchObject({
      status: 'stopped',
      stopReason: 'no-new-items',
      errorCode: 'EMIT_FAILED',
      message: 'channel closed',
    });
  });

  it('filters records and comments from another platform', async () => {
    const scroll = scriptedScroll([
      step({
        posts: [post('post-1', 'reddit'), post('post-2', 'x')],
        comments: [comment('post-1', 'comment-1', 'reddit'), comment('post-2', 'comment-2', 'x')],
      }),
      emptyStep(),
      emptyStep(),
    ]);
    const { controller, batches } = harness({ scroll, platform: 'reddit' });

    await controller.start(SUBJECT);

    expect(controller.state()).toMatchObject({ posts: 1, comments: 1 });
    expect(batches[0]?.records.map((value) => value.externalId)).toEqual(['post-1']);
    expect(batches[0]?.comments?.map((value) => value.externalId)).toEqual(['comment-1']);
  });
});
