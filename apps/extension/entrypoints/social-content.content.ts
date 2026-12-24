import { type SocialCaptureComment, type SocialCaptureRecord } from '@openscout/contracts';
import { browser, type Browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';

import { SocialCaptureQueue } from '../messaging/social-capture';
import {
  buildPlatformStatusReport,
  installPlatformStatusReporting,
  isPlatformStatusCheckMessage,
  type PlatformStatusReportMessage,
} from '../src/platforms/reporting.ts';
import {
  isPlatformEnabled,
  PLATFORM_STATUS_STORAGE_KEY,
  PlatformStatusStore,
} from '../src/platforms/status.ts';
import { sendRuntimeMessageQuietly } from '../src/extension-context';
import { socialAdapterRegistry } from '../src/platforms/social-registry.ts';
import { SOCIAL_CAPTURE_MATCHES } from '../src/runtime/social/allowlists.ts';
import {
  SOCIAL_SNAPSHOT_REQUEST_ACTION,
  SOCIAL_SNAPSHOT_REQUEST_CHANNEL,
} from '../src/runtime/social/snapshot.ts';
import { detectSocialAntiBot } from '../src/runtime/social/anti-bot.ts';
import {
  buildSocialDebugExport,
  isSocialDebugCaptureEnabled,
  isSocialDebugExportRequest,
  isSocialDebugStatusRequest,
  SOCIAL_DEBUG_CAPTURE_STORAGE_KEY,
  SocialDebugBuffer,
} from '../src/host/social/debug-capture.ts';
import {
  isSocialCaptureStop,
  parseHookMessage,
  SOCIAL_CAPTURE_READY_MESSAGE,
} from '../src/host/social/bridge.ts';
import {
  parseSocialHookControlEvent,
  postSocialHookControl,
} from '../src/host/social/hook-control.ts';
import { createPageNormalizer } from '../src/runtime/social/normalizer.ts';
import { classifySocialResponseStatus } from '../src/runtime/social/response-status.ts';
import { createJitteredScroller } from '../src/runtime/social/scroll.ts';
import {
  createSocialSessionController,
  type SocialSessionExpansionResult,
  type SocialSessionScroll,
  type SocialSessionStepResult,
  type SocialSessionStopReason,
} from '../src/runtime/social/capture-engine.ts';
import {
  buildPhaseCompleteMessage,
  createPageBookkeeping,
  createResetGate,
  createResetSequencer,
  createSocialBatchSender,
  createTaskSeenTracker,
  isTrustedUserInput,
  parseSocialArmConfig,
  parseSocialCaptureAckMessage,
  resetCaptureQueue,
  resolveDetailPhase,
  resolveSessionScrollSteps,
  respondToContentPing,
  type SocialArmConfig,
  type SocialBatchSender,
} from '../src/host/social/session-wiring.ts';
import {
  SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
  SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
  SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
} from '../src/runtime/task/social-dispatcher.ts';
import { isPageVisible, waitForPageVisible } from '../src/runtime/social/visibility.ts';

/**
 * Isolated-world entrypoint for social capture (design §5.3).
 *
 * Responsibilities:
 * - observe the MAIN-world hook through `window.message` (untrusted input);
 * - normalize into the local queue and stream batches to the background;
 * - run the task scroll phase and the user-assisted session controller.
 *
 * The session still needs a user-gesture entry point: the overlay that sends
 * `social.capture.arm` with a session subject is Task B10/desktop UI work, so
 * this script only starts a session when such an arm message arrives.
 *
 * Caps here mirror design §5.3/§5.4; every loop is bounded by a step/posts/
 * comments cap, and every listener is removed when WXT invalidates the context.
 */

const SEARCH_STEP_SETTLE_MS = 300;
const COMMENT_EXPAND_SETTLE_MS = 250;
const FINAL_SETTLE_MS = 400;
const TASK_DETAIL_MAX_SCROLL_STEPS = 20;
const SESSION_MAX_COMMENT_STEPS = 20;
const MAX_TRACKED_POST_URLS = 500;
const MAX_BUFFERED_SESSION_POSTS = 500;
const MAX_BUFFERED_SESSION_COMMENTS = 1_000;
const MAX_TASK_BUDGETS = 20;
const MAX_SCANNED_BUTTONS = 500;
const COMPLETION_SEND_ATTEMPTS = 3;
const COMPLETION_RETRY_DELAY_MS = 200;
const RESET_GATE_TIMEOUT_MS = 10_000;

const COMMENT_BUTTON_PATTERN =
  /(view|show|load|all|more).{0,16}(comment|repl)|comment|repl|评论|回复|展开|更多/i;

function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Stable block signal shared by HTTP stops and anti-bot page detection. */
interface CaptureBlockSignal {
  code: string;
  message: string;
  stop?: boolean;
  fatal?: boolean;
}

export default defineContentScript({
  matches: [...SOCIAL_CAPTURE_MATCHES],
  runAt: 'document_start',
  main(ctx) {
    const pageUrl = new URL(window.location.href);
    const adapter = socialAdapterRegistry.forUrl(pageUrl);
    const queue = new SocialCaptureQueue();

    // Hook lifecycle: the MAIN-world response hook is installed only while the
    // current page has a supported adapter and its platform is enabled. The
    // status store is the same table the popup and background write, so a
    // toggle disposes or installs the hook without a page reload.
    const platformStatusStore = new PlatformStatusStore();
    let hookSyncGeneration = 0;
    let hookSyncChain: Promise<void> = Promise.resolve();
    let hookSynced = false;
    let invalidated = false;

    function adapterSupportsCapture(candidate: NonNullable<typeof adapter>): boolean {
      const capabilities = candidate.capabilities;
      return capabilities.search || capabilities.detail || capabilities.comments;
    }

    /**
     * Installs or disposes the hook for the current page.
     *
     * Loads are generation-checked so a slow status read cannot override the
     * result of a newer toggle or handshake retry. The returned promise always
     * resolves; callers wait for a decision, not for a storage failure.
     */
    function syncSocialHook(): Promise<void> {
      const run = hookSyncGeneration + 1;
      hookSyncGeneration = run;
      const pending = (async (): Promise<void> => {
        if (invalidated) {
          return;
        }
        if (adapter === undefined || !adapterSupportsCapture(adapter)) {
          postSocialHookControl(window, 'dispose');
          if (run === hookSyncGeneration) {
            hookSynced = true;
          }
          return;
        }

        const table = await platformStatusStore.load();
        if (run !== hookSyncGeneration || invalidated) {
          return;
        }
        const enabled = isPlatformEnabled(table, adapter.platform);
        postSocialHookControl(window, enabled ? 'install' : 'dispose');
        if (!enabled && armed !== undefined && running) {
          // Disabling the platform must stop DOM/embedded snapshots too; the
          // MAIN-world dispose only stops network observation.
          handleCaptureBlock({
            code: 'PLATFORM_DISABLED',
            message: 'the platform was disabled during capture',
            stop: true,
            fatal: true,
          });
        }
        if (run === hookSyncGeneration) {
          hookSynced = true;
        }
      })();
      hookSyncChain = pending.catch(() => undefined);
      return hookSyncChain;
    }

    // Dev-only recording. Off unless the popup toggle wrote the storage flag;
    // the buffer stores only parsed hook fields and is cleared whenever the
    // flag turns off, so nothing accumulates during normal capture.
    const debugBuffer = new SocialDebugBuffer();
    let debugCaptureEnabled = false;

    const readDebugCaptureFlag = (): void => {
      try {
        void browser.storage.local
          .get(SOCIAL_DEBUG_CAPTURE_STORAGE_KEY)
          .then((stored) => {
            debugCaptureEnabled = isSocialDebugCaptureEnabled(
              stored[SOCIAL_DEBUG_CAPTURE_STORAGE_KEY],
            );
            if (!debugCaptureEnabled) {
              debugBuffer.clear();
            }
          })
          .catch(() => {
            debugCaptureEnabled = false;
            debugBuffer.clear();
          });
      } catch {
        // A context without extension storage (tests, restricted pages) keeps
        // debug recording off; normal capture does not depend on it.
        debugCaptureEnabled = false;
        debugBuffer.clear();
      }
    };

    const onDebugStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ): void => {
      if (areaName !== 'local' || !(SOCIAL_DEBUG_CAPTURE_STORAGE_KEY in changes)) {
        return;
      }
      debugCaptureEnabled = isSocialDebugCaptureEnabled(
        changes[SOCIAL_DEBUG_CAPTURE_STORAGE_KEY]?.newValue,
      );
      if (!debugCaptureEnabled) {
        debugBuffer.clear();
      }
    };

    readDebugCaptureFlag();
    let removeDebugStorageListener = (): void => undefined;
    try {
      browser.storage.onChanged.addListener(onDebugStorageChanged);
      removeDebugStorageListener = () => {
        browser.storage.onChanged.removeListener(onDebugStorageChanged);
      };
    } catch {
      // Storage events are a convenience; recording still follows the flag
      // read at load when the listener cannot be registered.
    }

    const onPlatformStatusStorageChanged = (
      changes: Record<string, { newValue?: unknown }>,
      areaName: string,
    ): void => {
      if (areaName !== 'local' || !(PLATFORM_STATUS_STORAGE_KEY in changes)) {
        return;
      }
      void syncSocialHook();
    };

    let removePlatformStatusStorageListener = (): void => undefined;
    try {
      browser.storage.onChanged.addListener(onPlatformStatusStorageChanged);
      removePlatformStatusStorageListener = () => {
        browser.storage.onChanged.removeListener(onPlatformStatusStorageChanged);
      };
    } catch {
      // Without storage events the startup sync still reflects the current table.
    }

    // The MAIN world posts the ready action once its listener exists. Re-syncing
    // here is what recovers an install posted before that listener attached.
    const onHookControlMessage = (event: MessageEvent): void => {
      if (parseSocialHookControlEvent(event, window) === 'ready') {
        void syncSocialHook();
      }
    };
    window.addEventListener('message', onHookControlMessage);

    // Bounded page-local bookkeeping. Nothing here survives a navigation.
    const bookkeeping = createPageBookkeeping(MAX_TRACKED_POST_URLS);
    const taskSeen = createTaskSeenTracker();
    const resetGate = createResetGate();
    const resetSequencer = createResetSequencer();
    const bufferedPosts: SocialCaptureRecord[] = [];
    const bufferedComments: SocialCaptureComment[] = [];
    /** Remaining task-wide budget keyed by task/session id (bounded). */
    const taskBudgets = new Map<string, { posts: number; comments: number }>();
    let activeCaptureKey = 'capture';

    const queuePort = {
      async enqueue(record: unknown): Promise<{ accepted: boolean; duplicate: boolean }> {
        const typed = record as SocialCaptureRecord;
        const key = `${typed.platform}:${typed.externalId}`;
        if (!bookkeeping.isResetting() && !taskSeen.checkAndMark(activeCaptureKey, 'post', key)) {
          return { accepted: false, duplicate: true };
        }
        const outcome = await queue.enqueue(record);
        if (outcome.accepted) {
          bookkeeping.addPostUrl(typed.url);
          if (bookkeeping.buffering() && bufferedPosts.length < MAX_BUFFERED_SESSION_POSTS) {
            bufferedPosts.push(typed);
          }
        }
        return outcome;
      },
      async enqueueComment(comment: unknown): Promise<{ accepted: boolean; duplicate: boolean }> {
        const typed = comment as SocialCaptureComment;
        const key = `${typed.platform}:${typed.externalId}`;
        if (
          !bookkeeping.isResetting() &&
          !taskSeen.checkAndMark(activeCaptureKey, 'comment', key)
        ) {
          return { accepted: false, duplicate: true };
        }
        const outcome = await queue.enqueueComment(comment);
        if (
          outcome.accepted &&
          bookkeeping.buffering() &&
          bufferedComments.length < MAX_BUFFERED_SESSION_COMMENTS
        ) {
          bufferedComments.push(typed);
        }
        return outcome;
      },
    };

    const normalizer = createPageNormalizer({
      registry: socialAdapterRegistry,
      queue: queuePort,
      pageUrl,
      // Social sites navigate in place; responses must join the live URL.
      getPageUrl: () => new URL(window.location.href),
    });

    const sendPlatformStatusReport = (report: PlatformStatusReportMessage): void => {
      // A transiently closed worker must never break capture startup. This
      // also covers Chrome's synchronous "Extension context invalidated"
      // throw after a reload/update while the page stayed open.
      sendRuntimeMessageQuietly(report);
    };
    const reportPlatformStatusNow = (): void => {
      const report = buildPlatformStatusReport(document, window.location.href, 'social');
      if (report !== undefined) {
        sendPlatformStatusReport(report);
      }
    };
    // Page-rendered markers only: on load and when the tab becomes visible.
    // There is no timer and no inferred logout from a transport error.
    const disposePlatformStatus = installPlatformStatusReporting({
      document,
      pageUrl: () => window.location.href,
      kind: 'social',
      send: sendPlatformStatusReport,
    });

    let armed: SocialArmConfig | undefined;
    let sender: SocialBatchSender | undefined;
    let running = false;
    /** Set after a session reset failure so late hook traffic is ignored. */
    let discardHooks = false;
    let generation = 0;
    let acceptChain: Promise<void> = Promise.resolve();
    let postResetChain: Promise<void> = Promise.resolve();
    let activeController: ReturnType<typeof createSocialSessionController> | undefined;
    let captureAbort: AbortController | undefined;
    /** Single-shot guard: a blocked capture reports at most one status. */
    let captureBlockReported = false;

    function readPageKind(): 'search' | 'detail' | 'unknown' {
      if (adapter === undefined) {
        return 'unknown';
      }
      try {
        // Social sites navigate in-place; always classify the live document
        // rather than the URL captured at document_start.
        return adapter.matchesPage(new URL(window.location.href));
      } catch {
        return 'unknown';
      }
    }

    /**
     * Asks the MAIN-world hook for known embedded detail JSON and, when the
     * adapter supports it, feeds a structured DOM snapshot into the normalizer.
     * Both paths are platform-scoped and still validated by the adapter.
     */
    function capturePageSnapshots(includeDomSnapshot = true): void {
      try {
        window.postMessage(
          {
            channel: SOCIAL_SNAPSHOT_REQUEST_CHANNEL,
            action: SOCIAL_SNAPSHOT_REQUEST_ACTION,
          },
          window.location.origin,
        );
      } catch {
        // A torn-down page has no snapshot to offer.
      }

      if (!includeDomSnapshot || adapter?.extractDomSnapshot === undefined) {
        return;
      }
      try {
        const body = adapter.extractDomSnapshot(document);
        if (body === undefined) {
          return;
        }
        const observation = {
          url: new URL(window.location.href),
          status: 200,
          contentType: 'application/json',
          body,
          capturedAt: new Date().toISOString(),
          source: 'dom' as const,
        };
        queueObservation(observation);
      } catch {
        // DOM extraction is best-effort; a malformed page yields no snapshot.
      }
    }

    function takeBufferedPosts(): SocialCaptureRecord[] {
      return bufferedPosts.splice(0, bufferedPosts.length);
    }

    function takeBufferedComments(): SocialCaptureComment[] {
      return bufferedComments.splice(0, bufferedComments.length);
    }

    function captureBudgetKey(config: SocialArmConfig): string {
      return config.taskId ?? config.sessionId ?? 'capture';
    }

    function budgetForCapture(config: SocialArmConfig): { posts: number; comments: number } {
      const key = captureBudgetKey(config);
      const previous = taskBudgets.get(key);
      // Detail pages re-observe focal posts for enrichment. That observation is
      // capped by the detail plan, not by the remaining search item budget.
      const previousPosts =
        config.phase === 'detail'
          ? Number.POSITIVE_INFINITY
          : (previous?.posts ?? Number.POSITIVE_INFINITY);
      const budget = {
        posts: Math.min(previousPosts, config.caps.maxItems),
        comments: Math.min(previous?.comments ?? Number.POSITIVE_INFINITY, config.caps.maxComments),
      };
      taskBudgets.delete(key);
      taskBudgets.set(key, budget);
      while (taskBudgets.size > MAX_TASK_BUDGETS) {
        const oldest = taskBudgets.keys().next();
        if (oldest.done === true) {
          break;
        }
        taskBudgets.delete(oldest.value);
      }
      return budget;
    }

    function consumeBudget(key: string, counts: { posts: number; comments: number }): void {
      const budget = taskBudgets.get(key);
      if (budget === undefined) {
        return;
      }
      budget.posts = Math.max(0, budget.posts - counts.posts);
      budget.comments = Math.max(0, budget.comments - counts.comments);
    }

    async function settle(milliseconds: number): Promise<void> {
      if (milliseconds > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, milliseconds);
        });
      }
      // Both chains resolve when every accepted hook message has finished
      // normalizing; normalization itself never waits on the page.
      await acceptChain;
      await postResetChain;
    }

    function queueObservation(message: NonNullable<ReturnType<typeof parseHookMessage>>): void {
      if (discardHooks) {
        return;
      }

      const accept = async (): Promise<void> => {
        const result = await normalizer.accept(message);
        bookkeeping.recordAccepted(result.posts, result.comments);
        if (result.posts + result.comments > 0) {
          sender?.notifyAccepted();
        }
      };

      if (bookkeeping.isResetting() && running) {
        // Post-arm hook traffic waits for the reset gate; pre-arm entries were
        // already queued on the accept chain and are cleared by the reset. The
        // arrival generation is captured so a newer arm's gate cannot adopt a
        // record that belonged to the older capture.
        const arrivalGeneration = generation;
        postResetChain = postResetChain
          .then(async () => {
            if (arrivalGeneration !== generation) {
              return;
            }
            const outcome = await resetGate.wait(RESET_GATE_TIMEOUT_MS);
            if (outcome !== 'open' || arrivalGeneration !== generation) {
              return;
            }
            await accept();
          })
          .catch(() => undefined);
        return;
      }

      acceptChain = acceptChain.then(accept).catch(() => undefined);
    }

    function onWindowMessage(event: MessageEvent): void {
      const message = parseHookMessage(event, pageUrl);
      if (message === undefined) {
        return;
      }
      if (debugCaptureEnabled) {
        // Only the parsed hook facts are kept: no headers, cookies or request
        // bodies ever reach this buffer.
        debugBuffer.record({
          url: message.url,
          status: message.status,
          contentType: message.contentType,
          body: message.body,
          pageUrl: window.location.href,
          capturedAt: message.capturedAt,
        });
      }
      // A server/auth/rate-limit failure is a stop signal, not an empty page.
      // Reporting and stopping happen once per capture; the failed response is
      // never normalized.
      // Only a real network response can prove a 401/403/429/5xx stop. An
      // embedded/DOM snapshot always carries status 200; a page-forged
      // snapshot must not be able to fail an otherwise healthy task.
      if (message.source === 'network') {
        const blocked = classifySocialResponseStatus(message.status);
        if (blocked !== undefined) {
          handleCaptureBlock(blocked);
          return;
        }
      }
      // The normalizer validates and dedupes, and never rejects.
      queueObservation(message);
    }

    function scrollPageOnce(): 'items' | 'empty' {
      // Last-moment guard: the page may have been hidden during the jittered
      // wait, and a hidden tab must not scroll.
      if (!isPageVisible(document)) {
        return 'empty';
      }
      try {
        const root = document.documentElement;
        const before = root?.scrollHeight ?? 0;
        const step = Math.max(400, Math.floor(window.innerHeight * 0.9));
        window.scrollBy(0, step);
        return (root?.scrollHeight ?? before) > before ? 'items' : 'empty';
      } catch {
        return 'empty';
      }
    }

    /** Clicks at most `maxClicks` bounded comment/reply expanders. */
    function expandCommentButtons(maxClicks: number): number {
      // A hidden tab must never click: the DOM may be throttled and the user
      // cannot see the result.
      if (!isPageVisible(document)) {
        return 0;
      }
      try {
        const nodes = document.querySelectorAll('button,[role="button"]');
        const limit = Math.min(nodes.length, MAX_SCANNED_BUTTONS);
        let clicks = 0;
        for (let index = 0; index < limit && clicks < maxClicks; index += 1) {
          const node = nodes[index];
          if (!(node instanceof HTMLElement)) {
            continue;
          }
          const text = (node.textContent ?? '').trim();
          if (text.length === 0 || text.length > 80) {
            continue;
          }
          if (!COMMENT_BUTTON_PATTERN.test(text)) {
            continue;
          }
          try {
            node.click();
            clicks += 1;
          } catch {
            // A detached button is skipped; expansion is best-effort.
          }
        }
        return clicks;
      } catch {
        return 0;
      }
    }

    async function sendRuntime(message: unknown): Promise<unknown> {
      try {
        return await browser.runtime.sendMessage(message);
      } catch {
        return undefined;
      }
    }

    function detectCaptureBlock(): CaptureBlockSignal | undefined {
      const body = document.body;
      // Visible text excludes scripts and hydration JSON that can legitimately
      // contain block-page words. jsdom has no innerText, so tests and a realm
      // without layout fall back to textContent.
      const bodyText =
        typeof body?.innerText === 'string' ? body.innerText : (body?.textContent ?? '');
      const detection = detectSocialAntiBot({
        title: document.title,
        bodyText,
      });
      return detection === undefined
        ? undefined
        : { code: detection.code, message: detection.message, stop: true, fatal: true };
    }

    /**
     * Single-shot stop for a blocked response or page.
     *
     * A task reports one failed status and ends its loop; a session asks its
     * controller to stop but keeps the generation so the already-captured done
     * batch is still emitted once.
     */
    function handleCaptureBlock(signal: CaptureBlockSignal): void {
      const config = armed;
      // A response can arrive after the run finished; only a live capture may
      // report a block.
      if (config === undefined || !running || captureBlockReported) {
        return;
      }
      captureBlockReported = true;
      const errorCode = signal.code;
      const message = signal.message.slice(0, 500);
      if (config.taskId !== undefined) {
        void sendRuntime({
          type: SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
          payload: {
            taskId: config.taskId,
            status: 'failed',
            errorCode,
            message,
          },
        });
        // No data batch may follow a blocked response. The task loop's finally
        // is stale after stopping, so this is the only cleanup: disarm the
        // page, reject late hook traffic and stop the sender from flushing.
        const blockedSender = sender;
        sender = undefined;
        discardHooks = true;
        armed = undefined;
        const abort = captureAbort;
        captureAbort = undefined;
        abort?.abort();
        stopActiveCapture('anti-bot');
        void blockedSender?.dispose().catch(() => undefined);
        return;
      }
      // Keep the generation: the controller still emits the done batch for
      // records captured before the block. Releasing the visibility wait lets
      // a session that was paused on a hidden tab finish that batch now.
      activeController?.stop('anti-bot');
      armed = undefined;
      discardHooks = true;
      const abort = captureAbort;
      captureAbort = undefined;
      abort?.abort();
    }

    async function reportTaskFailure(taskId: string, error: unknown): Promise<void> {
      const message = errorMessageOf(error).slice(0, 500);
      await sendRuntime({
        type: SOCIAL_CAPTURE_CONTENT_STATUS_MESSAGE,
        payload: {
          taskId,
          status: 'failed',
          errorCode: 'CAPTURE_FAILED',
          message,
        },
      });
    }

    async function sendCompletionWithRetry(message: unknown, label: string): Promise<boolean> {
      let lastError: unknown;
      for (let attempt = 1; attempt <= COMPLETION_SEND_ATTEMPTS; attempt += 1) {
        try {
          await browser.runtime.sendMessage(message);
          return true;
        } catch (error) {
          lastError = error;
          if (attempt < COMPLETION_SEND_ATTEMPTS) {
            await new Promise((resolve) => {
              setTimeout(resolve, COMPLETION_RETRY_DELAY_MS * attempt);
            });
          }
        }
      }
      console.warn(
        `[social-content] failed to send ${label} after ${COMPLETION_SEND_ATTEMPTS} attempts: ${errorMessageOf(lastError)}`,
      );
      return false;
    }

    async function sendTaskCompletion(
      config: SocialArmConfig,
      detailPhase: boolean,
      warnings: readonly string[],
    ): Promise<void> {
      const taskId = config.taskId;
      if (taskId === undefined) {
        return;
      }
      if (detailPhase) {
        await sendCompletionWithRetry(
          {
            ...buildPhaseCompleteMessage({
              type: SOCIAL_CAPTURE_DETAIL_COMPLETE_MESSAGE,
              taskId,
              pageUrl: window.location.href,
              warnings,
            }),
            ok: true,
          },
          'detail-complete',
        );
        return;
      }
      await sendCompletionWithRetry(
        buildPhaseCompleteMessage({
          type: SOCIAL_CAPTURE_SEARCH_COMPLETE_MESSAGE,
          taskId,
          postUrls: bookkeeping.postUrls(),
          warnings,
        }),
        'search-complete',
      );
    }

    async function runTaskCapture(
      config: SocialArmConfig,
      currentSender: SocialBatchSender,
      token: number,
      signal: AbortSignal,
    ): Promise<void> {
      const taskId = config.taskId;
      if (taskId === undefined || token !== generation) {
        return;
      }

      // The runner tells us which phase this tab is; fall back to the URL
      // classification for URL targets and redirected pages.
      const detailPhase = resolveDetailPhase(config, readPageKind());
      const wantsComments = config.depth === 'posts_metrics_comments';
      const scroller = createJitteredScroller({ step: () => scrollPageOnce() });
      const maxSteps = detailPhase
        ? TASK_DETAIL_MAX_SCROLL_STEPS
        : Math.max(1, config.caps.maxPages);

      // The first platform responses may already be queued before the arm
      // arrives; forward them before the first jittered scroll wait.
      await currentSender.flush();
      // Embedded search data (YouTube `ytInitialData`) is available on both
      // search and detail pages; DOM snapshots remain detail-only.
      capturePageSnapshots(detailPhase);
      await settle(SEARCH_STEP_SETTLE_MS);

      let emptySteps = 0;
      const initialTotals = bookkeeping.totals();
      let lastPosts = initialTotals.posts;
      let lastComments = initialTotals.comments;

      for (let step = 0; step < maxSteps; step += 1) {
        // A background tab waits here; it never scrolls until the user brings
        // the page foreground again. Aborting (stop/invalidation) exits without
        // scrolling, clicking or sending a completion.
        const visible = await waitForPageVisible(document, signal);
        if (!visible || token !== generation) {
          return;
        }
        const pageBlock = detectCaptureBlock();
        if (pageBlock !== undefined) {
          handleCaptureBlock(pageBlock);
          return;
        }

        const outcome = await scroller.step();
        await settle(SEARCH_STEP_SETTLE_MS);
        // A stop or block can arrive while the step settles; never click or
        // flush a batch for a capture that is no longer current.
        if (token !== generation) {
          return;
        }
        if (detailPhase && wantsComments && isPageVisible(document)) {
          const commentBlock = detectCaptureBlock();
          if (commentBlock !== undefined) {
            handleCaptureBlock(commentBlock);
            return;
          }
          const clicks = expandCommentButtons(4);
          if (clicks > 0) {
            await settle(COMMENT_EXPAND_SETTLE_MS);
          }
          capturePageSnapshots();
          await settle(COMMENT_EXPAND_SETTLE_MS);
        }
        if (token !== generation) {
          return;
        }
        await currentSender.flush();

        const totals = bookkeeping.totals();
        const newItems = totals.posts - lastPosts + (totals.comments - lastComments);
        lastPosts = totals.posts;
        lastComments = totals.comments;
        emptySteps = outcome === 'items' || newItems > 0 ? 0 : emptySteps + 1;

        if (
          totals.posts >= config.caps.maxItems ||
          totals.comments >= config.caps.maxComments ||
          emptySteps >= 2
        ) {
          break;
        }
      }

      if (token !== generation) {
        return;
      }
      await settle(FINAL_SETTLE_MS);
      // A stop or block can arrive during the final settle; without this check
      // the run could still flush and send an ok completion after a failure.
      if (token !== generation || captureBlockReported) {
        return;
      }
      // Task mode never emits a done batch: the dispatcher owns the single
      // task-level marker. Finish only waits for the page queue to drain so
      // every data batch is forwarded before the phase-complete message.
      await currentSender.finish();
      await sendTaskCompletion(config, detailPhase, currentSender.warnings());
    }

    async function runSessionCapture(
      config: SocialArmConfig,
      currentSender: SocialBatchSender,
      token: number,
      signal: AbortSignal,
    ): Promise<void> {
      const sessionId = config.sessionId;
      const subject = config.subject;
      if (
        sessionId === undefined ||
        subject === undefined ||
        adapter === undefined ||
        token !== generation
      ) {
        return;
      }

      await currentSender.flush();
      const initialPageKind = readPageKind();
      capturePageSnapshots(initialPageKind === 'detail');
      await settle(SEARCH_STEP_SETTLE_MS);
      const paced = createJitteredScroller({ step: () => scrollPageOnce() });

      const idleStep = (): SocialSessionStepResult => ({
        outcome: 'empty',
        posts: [],
        comments: [],
        pageUrl: window.location.href,
        pageKind: readPageKind(),
      });

      // A wrapper keeps jitter/pause behavior from `scroll.ts` while returning
      // the records normalized since the previous step to the controller.
      let lastStep: SocialSessionStepResult | undefined;
      const scroll: SocialSessionScroll = {
        async step(): Promise<SocialSessionStepResult> {
          const visible = await waitForPageVisible(document, signal);
          if (!visible || token !== generation) {
            return idleStep();
          }
          const pageBlock = detectCaptureBlock();
          if (pageBlock !== undefined) {
            handleCaptureBlock(pageBlock);
            return idleStep();
          }
          const before = bookkeeping.totals();
          const outcome = await paced.step();
          await settle(SEARCH_STEP_SETTLE_MS);
          const posts = takeBufferedPosts();
          const comments = takeBufferedComments();
          const totals = bookkeeping.totals();
          const revealed =
            outcome === 'items' || totals.posts > before.posts || totals.comments > before.comments;
          lastStep = {
            outcome: revealed ? 'items' : 'empty',
            posts,
            comments,
            pageUrl: window.location.href,
            pageKind: readPageKind(),
          };
          return lastStep;
        },
        pauseForUserInput(milliseconds?: number): void {
          if (milliseconds === undefined) {
            paced.pauseForUserInput();
          } else {
            paced.pauseForUserInput(milliseconds);
          }
        },
        isPaused: () => paced.isPaused(),
      };

      const expandComments = async (): Promise<SocialSessionExpansionResult> => {
        // Comment expansion is a click path: wait for a foreground tab and
        // skip the step entirely while hidden so no commentStep is consumed.
        const visible = await waitForPageVisible(document, signal);
        if (!visible || token !== generation) {
          return { comments: [], pageUrl: window.location.href, pageKind: readPageKind() };
        }
        const pageBlock = detectCaptureBlock();
        if (pageBlock !== undefined) {
          handleCaptureBlock(pageBlock);
          return { comments: [], pageUrl: window.location.href, pageKind: readPageKind() };
        }
        const clicks = expandCommentButtons(4);
        if (clicks > 0) {
          await settle(COMMENT_EXPAND_SETTLE_MS);
        }
        capturePageSnapshots();
        await settle(COMMENT_EXPAND_SETTLE_MS);
        return {
          comments: takeBufferedComments(),
          pageUrl: window.location.href,
          pageKind: readPageKind(),
        };
      };

      const onUserInput = (event: Event): void => {
        // window.scrollBy emits a scroll event too; only a real user gesture
        // may pause the paced scroller.
        if (!isTrustedUserInput(event)) {
          return;
        }
        scroll.pauseForUserInput();
      };
      window.addEventListener('scroll', onUserInput, { passive: true });
      window.addEventListener('click', onUserInput, { passive: true });
      window.addEventListener('keydown', onUserInput, { passive: true });

      const controller = createSocialSessionController({
        scroll,
        ...(config.depth === 'posts_metrics_comments' ? { expandComments } : {}),
        // The queue is the single batching path; the controller's own done
        // payload is replaced by the sender's empty done marker so records are
        // not streamed twice.
        emit: async () => {
          await currentSender.finish();
        },
        platform: adapter.platform,
        currentPageUrl: () => window.location.href,
        ...(config.query === undefined ? {} : { query: config.query }),
        createSessionId: () => sessionId,
        caps: {
          maxPosts: config.caps.maxItems,
          maxSteps: resolveSessionScrollSteps(config.caps.maxPages),
          maxCommentSteps: SESSION_MAX_COMMENT_STEPS,
          maxCommentsPerPost: config.caps.maxCommentsPerPost,
          maxComments: config.caps.maxComments,
        },
      });
      activeController = controller;

      try {
        // A blocked response may have arrived while the reset ran, before this
        // controller could start. It must not scroll a blocked page.
        if (captureBlockReported) {
          return;
        }
        await controller.start(subject);
        if (token === generation) {
          await currentSender.finish();
        }
      } finally {
        // A stopping controller may finish after a new arm started; only the
        // current generation may clear the shared session state. The
        // listeners are local to this run and are always removed.
        if (token === generation) {
          bookkeeping.stopBuffering();
          if (activeController === controller) {
            activeController = undefined;
          }
        }
        window.removeEventListener('scroll', onUserInput);
        window.removeEventListener('click', onUserInput);
        window.removeEventListener('keydown', onUserInput);
      }
    }

    function stopActiveCapture(reason: SocialSessionStopReason = 'user-stop'): void {
      // Aborting first releases any visibility wait so a stop never leaves a
      // pending loop sleeping until the page is foregrounded.
      const abort = captureAbort;
      captureAbort = undefined;
      abort?.abort();
      generation += 1;
      running = false;
      const controller = activeController;
      activeController = undefined;
      controller?.stop(reason);
    }

    function beginCapture(config: SocialArmConfig): {
      ok: boolean;
      armed: boolean;
      pageKind: 'search' | 'detail' | 'unknown';
    } {
      if (adapter === undefined) {
        return { ok: false, armed: false, pageKind: 'unknown' };
      }
      // An arm may arrive before the first status load finished (or after a
      // lost handshake). Request a fresh sync, but never block the arm reply.
      if (!hookSynced) {
        void syncSocialHook();
      }
      if (config.mode === 'session' && config.subject === undefined) {
        // The overlay must send the subject chosen by the user; without it the
        // first session batch cannot create a desktop run.
        return { ok: false, armed: false, pageKind: readPageKind() };
      }

      const sameTask = config.taskId !== undefined && config.taskId === armed?.taskId;
      const sameSession = config.sessionId !== undefined && config.sessionId === armed?.sessionId;
      if (running && (sameTask || sameSession)) {
        return { ok: true, armed: true, pageKind: readPageKind() };
      }

      // A previous page phase may still have a scheduled ack retry; dispose
      // it before the queue reset so it cannot resend old records.
      const previousSender = sender;
      // The first task arm on a freshly opened tab must adopt the responses the
      // page issued while it was loading (player, TweetDetail, PinResource,
      // GraphQL). Those observations are already in the local queue; clearing
      // them would leave detail/comments capture with nothing to normalize.
      const isInitialTaskArm = config.mode === 'task' && generation === 0 && armed === undefined;
      stopActiveCapture();
      captureAbort = new AbortController();
      const signal = captureAbort.signal;
      generation += 1;
      const token = generation;
      running = true;
      discardHooks = false;
      captureBlockReported = false;
      armed = config;
      bufferedPosts.length = 0;
      bufferedComments.length = 0;
      // Disable notifications from pre-arm normalizer results until the new
      // sender is explicitly enabled. A first task arm adopts them instead of
      // resetting; every later arm still starts from a clean queue.
      sender = undefined;
      if (!isInitialTaskArm) {
        resetGate.abort();
        resetGate.begin();
        postResetChain = Promise.resolve();
        bookkeeping.beginReset();
      }
      activeCaptureKey = captureBudgetKey(config);
      taskSeen.seed(activeCaptureKey, config.seenPostIds, config.seenCommentIds);
      const budget = budgetForCapture(config);
      const budgetKey = activeCaptureKey;

      const currentSender = createSocialBatchSender({
        queue,
        send: (message) => browser.runtime.sendMessage(message),
        mode: config.mode,
        platform: adapter.platform,
        ...(config.taskId === undefined ? {} : { taskId: config.taskId }),
        ...(config.sessionId === undefined ? {} : { sessionId: config.sessionId }),
        ...(config.mode === 'session' && config.subject !== undefined
          ? {
              session: {
                subject: config.subject,
                ...(config.query === undefined ? {} : { query: config.query }),
              },
            }
          : {}),
        pageUrl: window.location.href,
        maxPosts: budget.posts,
        maxComments: budget.comments,
        maxCommentsPerPost: config.caps.maxCommentsPerPost,
      });

      void (async () => {
        try {
          // Let the previous sender finish its in-flight flush and cancel any
          // retry before this capture starts clearing the shared queue.
          await previousSender?.dispose().catch(() => undefined);
          if (token !== generation) {
            return;
          }
          // A new arm starts from a clean queue: entries left by a previous
          // phase/page must not be attributed to this task or session. Resets
          // are serialized per page: a new capture never starts its reset while
          // an older generation is still clearing the shared queue. The first
          // task arm on a fresh document keeps the observations its own page
          // already produced.
          const reset = isInitialTaskArm
            ? { removed: 0, pending: 0, ok: true, stale: false }
            : await resetSequencer.run(() =>
                resetCaptureQueue({
                  waitForAcceptChain: () => acceptChain,
                  clearQueue: () => currentSender.clearQueue(),
                  forceClear: () => currentSender.forceClearQueue(),
                  pendingCount: () => queue.pendingCount(),
                  isCurrent: () => token === generation,
                  onCleared: () => {
                    if (token === generation) {
                      // The queue is drained: drop every pre-arm counter/URL and
                      // only now enable the new capture (session buffering too).
                      bookkeeping.reset(config.mode);
                    }
                  },
                }),
              );
          // A stale reset must not touch the gate, bookkeeping or armed state
          // owned by the newer capture.
          if (reset.stale || token !== generation) {
            return;
          }
          if (!reset.ok) {
            resetGate.abort();
            bookkeeping.abortReset();
            await currentSender.dispose();
            running = false;
            if (config.taskId !== undefined) {
              await reportTaskFailure(
                config.taskId,
                new Error('queue reset failed; pre-arm records could not be cleared'),
              );
            } else {
              // Session reset failure disarms the page: there is no sender and
              // no flush path, so late hook results must not enqueue forever.
              armed = undefined;
              discardHooks = true;
              console.warn(
                `[social-content] session queue reset failed with ${reset.pending} pending entries; capture disarmed`,
              );
            }
            return;
          }
          // The queue is clean and the accept chain is drained; only now may
          // this page's sender receive pre-arm/post-arm notifications.
          sender = currentSender;
          // Open the gate only after the new sender exists so records that
          // arrived during the reset are appended and sent, never discarded.
          resetGate.open();
          if (config.mode === 'session') {
            await runSessionCapture(config, currentSender, token, signal);
          } else {
            await runTaskCapture(config, currentSender, token, signal);
          }
        } catch (error) {
          if (token === generation) {
            if (config.taskId !== undefined) {
              await reportTaskFailure(config.taskId, error);
            } else {
              console.warn('[social-content] session failed', errorMessageOf(error));
            }
          }
        } finally {
          if (token === generation) {
            consumeBudget(budgetKey, currentSender.streamedCounts());
            running = false;
            // The run is over for this page; a later 401/403/429/5xx must not
            // fail a task that already completed.
            armed = undefined;
            await currentSender.finish().catch(() => undefined);
          }
        }
      })();

      return { ok: true, armed: true, pageKind: readPageKind() };
    }

    function onRuntimeMessage(
      message: unknown,
      senderInfo: Browser.runtime.MessageSender,
    ): unknown {
      if (senderInfo.id !== browser.runtime.id) {
        return undefined;
      }

      if (isSocialDebugStatusRequest(message)) {
        return {
          ok: true,
          enabled: debugCaptureEnabled,
          count: debugBuffer.count,
          bytes: debugBuffer.bytes,
          dropped: debugBuffer.dropped,
        };
      }

      if (isSocialDebugExportRequest(message)) {
        // The export is only meaningful on a page whose adapter produced the
        // recording; an unknown host keeps the stable unsupported code.
        if (adapter === undefined) {
          return {
            ok: false,
            code: 'UNSUPPORTED_PAGE',
            error: 'Debug export is only available on a supported social page',
          };
        }
        return {
          ok: true,
          ...buildSocialDebugExport({
            platform: adapter.platform,
            pageUrl: window.location.href,
            capturedAt: new Date().toISOString(),
            responses: debugBuffer.snapshot(),
            dropped: debugBuffer.dropped,
          }),
        };
      }

      if (isPlatformStatusCheckMessage(message)) {
        reportPlatformStatusNow();
        return { ok: true };
      }

      // TabManager's ready poll. It must stay not-ready until the hook has an
      // install/dispose decision; the dispatcher arms immediately on ready.
      const ping = respondToContentPing(message, window.location.href);
      if (ping !== undefined) {
        return hookSynced ? ping : { ready: false, url: ping.url };
      }

      if (isSocialCaptureStop(message)) {
        stopActiveCapture();
        armed = undefined;
        return { ok: true, armed: false };
      }

      const ack = parseSocialCaptureAckMessage(message);
      if (ack !== undefined) {
        void sender?.ack(ack);
        return { ok: true };
      }

      const config = parseSocialArmConfig(message);
      if (config !== undefined) {
        const result = beginCapture(config);
        return {
          ...result,
          ...(config.subject === undefined ? {} : { subject: config.subject }),
        };
      }

      return undefined;
    }

    window.addEventListener('message', onWindowMessage);
    browser.runtime.onMessage.addListener(onRuntimeMessage);

    const announceReady = (): void => {
      if (invalidated) {
        return;
      }
      // Ready ping: the background task runner waits for it before arming.
      try {
        void browser.runtime
          .sendMessage({
            type: SOCIAL_CAPTURE_READY_MESSAGE,
            pageUrl: pageUrl.href,
            ...(adapter === undefined
              ? {}
              : { platform: adapter.platform, adapterVersion: adapter.version }),
          })
          .catch(() => undefined);
      } catch {
        // No background listener is a normal transient state during startup.
      }
    };

    // The dispatcher arms as soon as it receives this ping. Finish the initial
    // hook sync first so the first search response cannot race a late install.
    // A ready handshake may supersede that load; in that case wait for the
    // newest sync so this ping never overtakes its install decision.
    void (async () => {
      await syncSocialHook();
      await hookSyncChain;
      announceReady();
    })();

    ctx.onInvalidated(() => {
      invalidated = true;
      hookSyncGeneration += 1;
      postSocialHookControl(window, 'dispose');
      removePlatformStatusStorageListener();
      window.removeEventListener('message', onHookControlMessage);
      disposePlatformStatus();
      removeDebugStorageListener();
      debugBuffer.clear();
      void sender?.dispose();
      resetGate.abort();
      stopActiveCapture();
      bookkeeping.beginReset();
      window.removeEventListener('message', onWindowMessage);
      browser.runtime.onMessage.removeListener(onRuntimeMessage);
      armed = undefined;
      sender = undefined;
    });
  },
});
