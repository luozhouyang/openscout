import type {
  AgentChatCancelInput,
  AgentChatReconnectInput,
  AgentChatReconnectOutput,
  AgentChatStartInput,
  AgentGetSessionOutput,
  AgentMessage,
  AgentSession,
  AgentSessionIdInput,
  AgentSessionStatus,
  AgentSessionUpdateInput,
  AgentToolCall,
  JsonObject,
  ReasoningEffort,
} from '@openscout/contracts';
import { AppError, isAppError, REDACTED, redactSecrets } from '@openscout/shared';
import type {
  LanguageModel,
  LanguageModelUsage,
  ToolLoopAgent,
  ToolSet,
  UIMessage,
  UIMessageChunk,
  UIMessageStreamOutcome,
} from 'ai';
import { createAgentUIStream, createUIMessageStream, generateId, isToolUIPart } from 'ai';

import type { AgentStreamRegistry } from './stream-registry.ts';

/**
 * Desktop agent service: the bridge between the AI SDK native agent loop and
 * the renderer (over IPC) plus SQLite (through a narrow repository port).
 *
 * Nothing here reads environment variables, imports Electron, or opens the
 * database directly; the composition root injects all of it.
 */

/**
 * Narrow IPC sender port. Structurally identical to the registry's sender, so
 * a `WebContents` satisfies both.
 */
export interface StreamSender {
  send(channel: string, payload: unknown): void;
  isDestroyed?(): boolean;
}

/** Only the repository methods this service actually needs. */
export interface AgentRepositoryPort {
  saveSession(session: AgentSession): void;
  getSession(sessionId: string): AgentSession | undefined;
  listSessions(): AgentSession[];
  updateSessionGoal(sessionId: string, goal: string): AgentSession | undefined;
  deleteSession(sessionId: string): boolean;
  saveMessage(message: AgentMessage): void;
  listMessages(sessionId: string): AgentMessage[];
  saveToolCall(call: AgentToolCall): void;
}

/** A model plus the id to record in usage metadata. */
export interface ResolvedAgentModel {
  model: LanguageModel;
  modelId?: string;
  /** Effective level for this run; absent leaves the provider default. */
  reasoning?: ReasoningEffort;
}

/** Per-run model selection sent by the renderer. */
export interface AgentModelSelection {
  providerId?: string;
  reasoning?: ReasoningEffort;
}

/**
 * Per-run context handed to `createAgent`.
 *
 * The composition root uses it to select the enabled skill catalog and apply
 * the session's skill overrides; the chat service itself never builds tools.
 */
export interface AgentRunContext {
  sessionId: string;
  skillOverrides: { include: string[]; exclude: string[] };
  /**
   * Filled in by `createAgent` with the provenance of every external tool it
   * exposes, so the service can persist `(serverId, originalName)` next to the
   * namespaced name. Empty when no external tools are present.
   */
  toolOrigins: Map<string, { serverId: string; originalName: string }>;
  /** Effective reasoning level for this run. */
  reasoning?: ReasoningEffort;
}

export interface AgentServiceOptions {
  /**
   * Builds the model directly. Either this or `resolveModel` is required; the
   * provider-aware composition root should prefer `resolveModel` so the model
   * id travels with the instance for usage metadata.
   */
  createModel?: (() => LanguageModel | Promise<LanguageModel>) | undefined;
  /** Resolves the model and its id (normally from the provider service). */
  resolveModel?:
    | ((sessionId: string, selection?: AgentModelSelection) => Promise<ResolvedAgentModel>)
    | undefined;
  createAgent: (
    model: LanguageModel,
    context: AgentRunContext,
  ) => ToolLoopAgent<never, ToolSet> | Promise<ToolLoopAgent<never, ToolSet>>;
  repository: AgentRepositoryPort;
  streams: AgentStreamRegistry;
  now?: () => string;
  createId?: () => string;
  /**
   * Extra literal secrets (provider API keys, tokens read from configuration)
   * that must never appear in an error surfaced to the renderer. The injected
   * provider service knows these values; the service does not read config.
   */
  secrets?: readonly string[] | undefined;
  /**
   * Resolves the literal secrets (provider API keys) to redact, called once
   * per run before streaming. This covers keys saved after startup; the
   * composition root lists provider metadata and decrypts each key from the
   * secret store. A rejection is ignored (the last known list is kept), so a
   * credential lookup can never fail a chat run.
   */
  resolveSecrets?: (() => Promise<readonly string[]>) | undefined;
  /**
   * Accepted so the composition root can keep one configuration object. The
   * injected `createAgent` closes over them (the service never reaches inside
   * a `ToolLoopAgent`).
   */
  maxSteps?: number;
  maxTokens?: number;
}

/** Provenance of the external tools exposed in one run, by namespaced name. */
type ToolOrigins = ReadonlyMap<string, { serverId: string; originalName: string }>;

interface KnownToolCall {
  tool: string;
  input: unknown;
}

/** Tool-call ids seeded from the renderer's history. */
interface SeededToolCalls {
  known: Map<string, KnownToolCall>;
  /**
   * Ids that came from `input.messages`. Their rows may already exist (and be
   * terminal), so the run-end sweep must never rewrite them; an id leaves this
   * set only when the run observes it live.
   */
  seededIds: Set<string>;
}

/** Tool part states that already carry a durable outcome. */
const TERMINAL_TOOL_STATES = new Set(['output-available', 'output-error', 'output-denied']);

const DEFAULT_GOAL = 'Research session';
const UNKNOWN_TOOL = 'unknown';
const MAX_ERROR_LENGTH = 280;

/** Common bearer-token shaped secrets (`sk-...`, `sk-proj-...`). */
const API_KEY_TOKEN_PATTERN = /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{2,}/g;
const BEARER_TOKEN_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const NAMED_SECRET_PATTERN =
  /("?(?:api[-_]?key|access[-_]?key|authorization|token|secret|password)"?\s*[:=]\s*"?)[^"\s,}]+/gi;

/**
 * Turns any thrown/reported error into one IPC-safe line.
 *
 * Structured payloads are passed through `redactSecrets` (key-based redaction);
 * `Error` messages and strings get pattern-based redaction instead, because
 * the secret is usually embedded in free text there. Configured secrets (keys
 * the provider service knows about) are removed verbatim as a last line of
 * defense. `AppError` codes are preserved as a `CODE: message` prefix so the
 * renderer can tell rate limits, cancellations and model failures apart. The
 * result is truncated so a raw provider body cannot flood the renderer.
 */
export function redactStreamError(error: unknown, secrets: readonly string[] = []): string {
  const code = isAppError(error) ? error.code : undefined;
  let message: string;
  if (error instanceof Error) {
    message = error.message;
  } else if (typeof error === 'string') {
    message = error;
  } else {
    try {
      message = JSON.stringify(redactSecrets(error)) ?? String(error);
    } catch {
      message = String(error);
    }
  }

  let redacted = message
    .replace(API_KEY_TOKEN_PATTERN, REDACTED)
    .replace(BEARER_TOKEN_PATTERN, REDACTED)
    .replace(NAMED_SECRET_PATTERN, `$1${REDACTED}`);

  redacted = redactConfiguredSecrets(redacted, secrets);

  const normalized = redacted.replace(/\s+/g, ' ').trim();
  const body =
    normalized.length === 0
      ? 'The research run failed'
      : normalized.length > MAX_ERROR_LENGTH
        ? `${normalized.slice(0, MAX_ERROR_LENGTH)}…`
        : normalized;

  return code === undefined ? body : `${code}: ${body}`;
}

function redactConfiguredSecrets(message: string, secrets: readonly string[]): string {
  let redacted = message;
  for (const secret of secrets) {
    if (secret.length === 0) continue;
    redacted = redacted.split(secret).join(REDACTED);
  }
  return redacted;
}

export class AgentService {
  private readonly resolveModel: (
    sessionId: string,
    selection?: AgentModelSelection,
  ) => Promise<ResolvedAgentModel>;
  private readonly createAgent: (
    model: LanguageModel,
    context: AgentRunContext,
  ) => ToolLoopAgent<never, ToolSet> | Promise<ToolLoopAgent<never, ToolSet>>;
  private readonly repository: AgentRepositoryPort;
  private readonly streams: AgentStreamRegistry;
  private readonly now: () => string;
  private readonly createId: () => string;
  /**
   * Literal secrets scrubbed from every error surfaced to the renderer.
   * Refreshed from `resolveSecrets` at the start of each run; concurrent runs
   * share this one configured list (refresh is idempotent, so the newest
   * snapshot applies to all in-flight redaction). Injected `secrets` seed the
   * initial value for tests and callers that already know the keys.
   */
  private secrets: readonly string[];
  private readonly resolveSecrets: (() => Promise<readonly string[]>) | undefined;
  /** Bound so the same redaction (including configured secrets) is used everywhere. */
  private readonly redactError: (error: unknown) => string;
  /**
   * Run-level error redaction for the `error` chunk. Codes from `AppError`
   * (`RATE_LIMITED`, `TASK_CANCELLED`, …) pass through; a plain provider or
   * model failure has no code, so it is reported as `MODEL_ERROR` to keep the
   * renderer contract ("every stream error is `CODE: message`") intact.
   */
  private readonly redactRunError: (error: unknown) => string;

  /** runId → abort controller for every in-flight run. */
  private readonly controllers = new Map<string, AbortController>();
  /** runId → the run's settle promise, so cancel can wait for its status write. */
  private readonly runCompletions = new Map<string, Promise<void>>();
  /** sessionId → the single run allowed to be active for that session. */
  private readonly activeRunBySession = new Map<string, string>();
  /**
   * Session ids whose run was still active when the session was deleted. Such
   * a run may unwind and try to write its final status, assistant message,
   * usage or tool rows; every such write is skipped so a deleted session can
   * never be resurrected with `DEFAULT_GOAL`. The id is removed once the run
   * settles, so the set is bounded by in-flight runs, not by deletes.
   */
  private readonly deletedSessions = new Set<string>();

  constructor(options: AgentServiceOptions) {
    const createModel = options.createModel;
    const resolveModel = options.resolveModel;
    if (resolveModel === undefined && createModel === undefined) {
      throw new Error('AgentService requires createModel or resolveModel');
    }
    this.resolveModel =
      resolveModel ??
      (async (_sessionId: string, _selection?: AgentModelSelection) => {
        if (createModel === undefined) {
          // Unreachable given the constructor guard; keeps the closure total.
          throw new Error('AgentService requires createModel or resolveModel');
        }
        return { model: await createModel() };
      });
    this.createAgent = options.createAgent;
    this.repository = options.repository;
    this.streams = options.streams;
    this.now = options.now ?? (() => new Date().toISOString());
    this.createId = options.createId ?? (() => generateId());
    this.secrets = options.secrets ?? [];
    this.resolveSecrets = options.resolveSecrets;
    this.redactError = (error: unknown) => redactStreamError(error, this.secrets);
    this.redactRunError = (error: unknown) =>
      isAppError(error) ? this.redactError(error) : `MODEL_ERROR: ${this.redactError(error)}`;
    // `maxSteps` / `maxTokens` stay on the options object for the composition
    // root; the injected `createAgent` owns them (the service never reaches
    // inside a `ToolLoopAgent`).
  }

  /**
   * Starts a run and returns immediately; chunks are streamed through the
   * registry. Persists the session and the newest user message first so a
   * renderer reload during the run can rebuild the conversation.
   */
  async startChat(input: AgentChatStartInput, sender: StreamSender): Promise<{ runId: string }> {
    if (this.activeRunBySession.has(input.sessionId)) {
      throw new AppError('INVALID_INPUT', 'A research run is already active for this session');
    }

    const runId = input.runId ?? this.createId();
    // A renderer-supplied run id must never alias an in-flight run: `open`
    // would reset that run's buffer and the map writes would clobber its
    // controller.
    if (this.controllers.has(runId)) {
      throw new AppError('INVALID_INPUT', 'A research run with this id is already active');
    }

    const controller = new AbortController();

    this.controllers.set(runId, controller);
    this.activeRunBySession.set(input.sessionId, runId);
    this.streams.open(runId, sender);

    try {
      this.ensureSession(input.sessionId, input.messages);
      this.persistLastUserMessage(input.sessionId, input.messages);
    } catch (error) {
      this.releaseRun(runId, input.sessionId);
      throw new AppError('DATABASE_ERROR', 'Unable to persist the research session', {
        cause: error,
      });
    }

    // Deferred one microtask so the IPC round trip returns before model/agent
    // construction starts. The promise is kept so `cancel` can wait for the
    // run's final status write instead of returning before the renderer's
    // refetch would see it; `runChat` owns its own failure handling.
    const completion = Promise.resolve()
      .then(() => this.runChat(runId, input, controller.signal))
      .catch((error: unknown) => {
        try {
          this.streams.push(runId, { type: 'error', errorText: this.redactRunError(error) });
          this.saveSessionStatus(
            input.sessionId,
            controller.signal.aborted ? 'cancelled' : 'failed',
          );
        } catch {
          // A persistence failure here must not become an unhandled rejection.
        }
      })
      .finally(() => {
        this.releaseRun(runId, input.sessionId);
        // The run and its last-resort error path have fully settled, so a
        // tombstone from deleting it can no longer suppress a real write.
        // Clearing it here keeps `deletedSessions` bounded by in-flight runs
        // instead of growing for the whole process lifetime.
        this.deletedSessions.delete(input.sessionId);
      });
    this.runCompletions.set(runId, completion);
    void completion.finally(() => {
      this.runCompletions.delete(runId);
    });

    return { runId };
  }

  /** Aborts a run when the controller exists and belongs to `sessionId`. */
  async cancel(input: AgentChatCancelInput): Promise<{ cancelled: boolean }> {
    if (this.activeRunBySession.get(input.sessionId) !== input.runId) {
      return { cancelled: false };
    }
    const controller = this.controllers.get(input.runId);
    if (controller === undefined) return { cancelled: false };
    controller.abort();
    // Wait for the run to unwind and persist its cancelled/completed status.
    // Returning earlier makes the renderer refetch the pre-stop row and leaves
    // the Stop button looking inert.
    await this.runCompletions.get(input.runId);
    return { cancelled: true };
  }

  /** Replays the buffered chunks of the session's active run, if any. */
  reconnect(input: AgentChatReconnectInput): AgentChatReconnectOutput {
    const runId = this.activeRunBySession.get(input.sessionId);
    if (runId === undefined) return { chunks: [] };

    const replay = this.streams.reconnect(runId);
    if (replay === undefined) return { chunks: [] };

    // Buffer chunks are always UI-message objects; the contract keeps them as
    // loose records until the renderer validates them.
    return { runId, chunks: replay.chunks as Record<string, unknown>[] };
  }

  getSession(input: AgentSessionIdInput): AgentGetSessionOutput | undefined {
    const session = this.repository.getSession(input.sessionId);
    if (session === undefined) {
      return undefined;
    }
    return { session, messages: this.repository.listMessages(input.sessionId) };
  }

  listSessions(): AgentSession[] {
    return this.repository.listSessions();
  }

  /** Renames a session; an absent session is an invalid input, not a no-op. */
  renameSession(input: AgentSessionUpdateInput): AgentSession {
    const session = this.repository.updateSessionGoal(input.sessionId, input.goal);
    if (session === undefined) {
      throw new AppError('INVALID_INPUT', `Agent session "${input.sessionId}" does not exist`);
    }
    return session;
  }

  /** IPC-facing alias: `agent.updateSession` is the rename operation. */
  updateSession(input: AgentSessionUpdateInput): AgentSession {
    return this.renameSession(input);
  }

  /**
   * Deletes a session, stopping any run that is still active for it first.
   *
   * The tombstone is recorded before the abort so the run cannot write a late
   * status/message/tool row while it unwinds, and the repository delete stays
   * idempotent: deleting an already-missing session reports `deleted: false`
   * instead of throwing.
   */
  deleteSession(input: AgentSessionIdInput): { deleted: boolean } {
    const { sessionId } = input;
    const activeRunId = this.activeRunBySession.get(sessionId);

    if (activeRunId !== undefined) {
      // Tombstone before the abort so the run cannot write a late status,
      // message, usage or tool row while it unwinds. The run's settle handler
      // clears it once that unwind is complete; an idle session needs no
      // tombstone because nothing can write for it.
      this.deletedSessions.add(sessionId);
      // Give a renderer still showing this run a terminal chunk before the
      // replay buffer is released.
      this.streams.push(activeRunId, { type: 'abort' });
      this.controllers.get(activeRunId)?.abort();
      this.releaseRun(activeRunId, sessionId);
    }

    return { deleted: this.repository.deleteSession(sessionId) };
  }

  /**
   * Persists the run's skill overrides on the session so a reconnect keeps
   * them. A missing session is ignored: `startChat` already created it.
   */
  private persistSkillOverrides(sessionId: string, input: AgentChatStartInput): void {
    if (this.deletedSessions.has(sessionId)) return;
    const include = input.skillNames ?? [];
    const exclude = input.disabledSkillNames ?? [];
    // No overrides means "use the global toggles"; writing an empty object
    // would only add noise to every session's metadata.
    if (include.length === 0 && exclude.length === 0) return;

    const existing = this.repository.getSession(sessionId);
    if (existing === undefined) return;
    this.repository.saveSession({
      ...existing,
      metadata: {
        ...existing.metadata,
        skillOverrides: { include: [...include], exclude: [...exclude] },
      },
      updatedAt: this.now(),
    });
  }

  /**
   * Refreshes the configured literal secrets before a run starts. Idempotent;
   * a rejection keeps the previously-known list (never discarding a known
   * secret and never failing the run because credentials could not be read).
   */
  private async refreshSecrets(): Promise<void> {
    if (this.resolveSecrets === undefined) return;
    try {
      const resolved = await this.resolveSecrets();
      this.secrets = resolved.filter((secret) => secret.length > 0);
    } catch {
      // Keep the last known list; secret resolution must not fail the run.
    }
  }

  /**
   * Runs the agent and mirrors the UI stream into the registry.
   *
   * `createUIMessageStream` is used exactly as the brief requires: the agent
   * UI stream is merged into a writing stream whose `onEnd` gives us the final
   * `responseMessage` and the operation `outcome`. The inner stream's outcome
   * is copied into the outer writer so `completed`/`failed`/`aborted` are not
   * lost between the two wrappers.
   */
  private async runChat(
    runId: string,
    input: AgentChatStartInput,
    signal: AbortSignal,
  ): Promise<void> {
    const sessionId = input.sessionId;
    // Refresh the configured-key snapshot so keys saved after startup are
    // redacted from this run's errors. Failure keeps the previous list.
    await this.refreshSecrets();
    this.persistSkillOverrides(sessionId, input);
    // Resume support: a history containing an answered approval has no
    // `tool-input-available` chunk, so the tool name/input for the resumed call
    // are seeded from the message parts. Without this, the final
    // `tool-output-*` row would be persisted as `unknown` / `null`. The seeded
    // ids are also excluded from the run-end sweep: their rows belong to
    // earlier runs and must not be rewritten as cancelled/failed here.
    const seeded = seedKnownToolCalls(input.messages);
    const knownToolCalls = seeded.known;
    const toolOrigins = new Map<string, { serverId: string; originalName: string }>();
    try {
      const selection: AgentModelSelection = {
        ...(input.providerId === undefined ? {} : { providerId: input.providerId }),
        ...(input.reasoning === undefined ? {} : { reasoning: input.reasoning }),
      };
      const { model, modelId, reasoning } = await this.resolveModel(sessionId, selection);
      const agent = await this.createAgent(model, {
        sessionId,
        skillOverrides: {
          include: [...(input.skillNames ?? [])],
          exclude: [...(input.disabledSkillNames ?? [])],
        },
        ...(reasoning === undefined ? {} : { reasoning }),
        toolOrigins,
      });

      const stream = createUIMessageStream<UIMessage>({
        originalMessages: toUiMessages(input.messages),
        onError: this.redactRunError,
        onEnd: ({ responseMessage, outcome, isAborted, isCancelled }) => {
          this.finishRun(
            sessionId,
            responseMessage,
            outcome,
            knownToolCalls,
            seeded.seededIds,
            {
              signal,
              modelId,
              isAborted,
              isCancelled: isCancelled === true,
            },
            toolOrigins,
          );
        },
        execute: async ({ writer }) => {
          const inner = await createAgentUIStream({
            agent,
            uiMessages: input.messages,
            abortSignal: signal,
            sendReasoning: true,
            // Tool failures reach this callback too (the SDK routes tool
            // errors through the stream's `onError`). They are not model
            // failures, so they get the plain redaction without a
            // `MODEL_ERROR` prefix; `redactRunError` stays on the run-level
            // `error` chunks and catches.
            onError: this.redactError,
            // The finish part produces the usage metadata for the response
            // message; the outer stream forwards it to `onEnd` so the session
            // row can record tokens and model.
            messageMetadata: ({ part }) =>
              part.type === 'finish' ? usageMetadata(part.totalUsage, modelId) : undefined,
            onEnd: ({ outcome }) => {
              writer.setOutcome(outcome);
            },
          });
          writer.merge(inner);
        },
      });

      for await (const chunk of stream) {
        // Provider-executed tool failures bypass `onError`, so their
        // `errorText` is redacted once, here, and the redacted copy is what the
        // renderer (and the repository below) ever sees.
        const safeChunk = redactToolErrorChunk(chunk, this.redactError);
        this.streams.push(runId, safeChunk);
        this.recordToolCall(sessionId, knownToolCalls, seeded.seededIds, safeChunk, toolOrigins);
      }
    } catch (error) {
      this.streams.push(runId, { type: 'error', errorText: this.redactRunError(error) });
      const status = signal.aborted ? 'cancelled' : 'failed';
      this.settleRemainingToolCalls(
        sessionId,
        knownToolCalls,
        seeded.seededIds,
        status,
        toolOrigins,
      );
      this.saveSessionStatus(sessionId, status);
    } finally {
      this.releaseRun(runId, sessionId);
    }
  }

  private finishRun(
    sessionId: string,
    responseMessage: UIMessage,
    outcome: UIMessageStreamOutcome,
    knownToolCalls: Map<string, KnownToolCall>,
    seededIds: ReadonlySet<string>,
    flags: {
      signal: AbortSignal;
      modelId?: string | undefined;
      isAborted: boolean;
      isCancelled: boolean;
    },
    toolOrigins: ToolOrigins,
  ): void {
    // The session was deleted while this run was unwinding: persist nothing.
    if (this.deletedSessions.has(sessionId)) return;

    const parts = redactToolErrorParts(responseMessage.parts, this.redactError);
    // Every AI SDK step inserts a `step-start` marker, so a raw part count is
    // not evidence of an answer: `stream-start` + `finish` alone yields one
    // `step-start` part and no real content.
    const meaningfulParts = parts.filter((part) => part.type !== 'step-start');
    const hasContent = meaningfulParts.length > 0;

    if (responseMessage.id.length > 0 && hasContent) {
      this.repository.saveMessage({
        id: responseMessage.id,
        sessionId,
        role: 'assistant',
        content: textOfParts(parts),
        parts,
        createdAt: this.now(),
      });
    }

    const status = resolveSessionStatus(outcome, flags);
    // An empty "completed" response is not a successful research answer.
    let sessionStatus: AgentSessionStatus =
      status === 'completed' && !hasContent ? 'failed' : status;
    // A run that stopped to ask the user for approval is not finished: the
    // renderer replies with an approval response and the chat resumes. Keep
    // the session resumable instead of reporting a terminal status.
    if (sessionStatus === 'completed' && hasPendingApproval(parts)) {
      sessionStatus = 'active';
    }
    // A "completed" outcome can still leave a live tool call behind (e.g. a
    // provider that only streamed a preliminary result). That is not a
    // successful answer: fail the run so the open row is swept below.
    if (sessionStatus === 'completed' && hasLiveUnsettledToolCalls(knownToolCalls, seededIds)) {
      sessionStatus = 'failed';
    }
    // A run that did not complete must not leave tool rows running; a run that
    // is waiting for approval keeps its tool calls pending on purpose.
    if (sessionStatus === 'cancelled' || sessionStatus === 'failed') {
      this.settleRemainingToolCalls(
        sessionId,
        knownToolCalls,
        seededIds,
        sessionStatus,
        toolOrigins,
      );
    }
    this.saveSessionStatus(sessionId, sessionStatus);
    this.persistUsageMetadata(sessionId, responseMessage.metadata, flags.modelId);
  }

  /**
   * Merges the usage metadata the stream attached to the response message into
   * the session's `metadata`. Existing keys (goal source, plan id, …) are
   * preserved; usage fields from the newest run win.
   */
  private persistUsageMetadata(
    sessionId: string,
    metadata: unknown,
    fallbackModelId: string | undefined,
  ): void {
    if (this.deletedSessions.has(sessionId)) return;

    const usage = readUsageMetadata(metadata, fallbackModelId);
    if (Object.keys(usage).length === 0) return;

    const existing = this.repository.getSession(sessionId);
    if (existing === undefined) return;

    this.repository.saveSession({
      ...existing,
      metadata: { ...existing.metadata, ...usage },
      updatedAt: this.now(),
    });
  }

  /**
   * Forces every tool call observed live in this run to a terminal state.
   * Seeded historical ids are skipped: their rows may be complete already, and
   * the repository upsert would clear their stored output with this synthetic
   * error. Used when the run ends (cancelled/failed) before the call produced a
   * final output.
   */
  private settleRemainingToolCalls(
    sessionId: string,
    known: Map<string, KnownToolCall>,
    seededIds: ReadonlySet<string>,
    status: 'cancelled' | 'failed',
    toolOrigins: ToolOrigins,
  ): void {
    if (this.deletedSessions.has(sessionId)) return;
    if (known.size === 0) return;

    const error =
      status === 'cancelled'
        ? 'The research run ended before the tool call finished (cancelled)'
        : 'The research run failed before the tool call finished';
    const completedAt = this.now();

    for (const [id, call] of known) {
      if (seededIds.has(id)) continue;
      this.repository.saveToolCall({
        id,
        sessionId,
        tool: call.tool,
        ...this.originFor(toolOrigins, call.tool),
        input: call.input,
        status,
        completedAt,
        error: this.redactError(error),
        evidenceIds: [],
      });
    }
    known.clear();
  }

  /**
   * Provenance to store next to a tool name. Empty for built-in tools, which
   * have no external server; the spread keeps the stored row shaped the same
   * either way.
   */
  private originFor(
    toolOrigins: ToolOrigins,
    toolName: string,
  ): { serverId?: string; originalTool?: string } {
    const origin = toolOrigins.get(toolName);
    return origin === undefined
      ? {}
      : { serverId: origin.serverId, originalTool: origin.originalName };
  }

  /**
   * Persists tool lifecycle events from UI chunks. Evidence ids are unknown at
   * this layer and default to `[]`; a later task links them.
   */
  private recordToolCall(
    sessionId: string,
    known: Map<string, KnownToolCall>,
    seededIds: Set<string>,
    chunk: UIMessageChunk,
    toolOrigins: ToolOrigins,
  ): void {
    // A deleted session must not gain tool rows from a run still draining.
    if (this.deletedSessions.has(sessionId)) return;

    switch (chunk.type) {
      case 'tool-input-available': {
        // The run is driving this call now, so it is eligible for the end-of-run
        // sweep even when the id also appeared in the history.
        seededIds.delete(chunk.toolCallId);
        known.set(chunk.toolCallId, { tool: chunk.toolName, input: chunk.input });
        this.repository.saveToolCall({
          id: chunk.toolCallId,
          sessionId,
          tool: chunk.toolName,
          ...this.originFor(toolOrigins, chunk.toolName),
          input: chunk.input,
          status: 'running',
          startedAt: this.now(),
          evidenceIds: [],
        });
        return;
      }

      case 'tool-input-error': {
        seededIds.delete(chunk.toolCallId);
        known.set(chunk.toolCallId, { tool: chunk.toolName, input: chunk.input });
        this.repository.saveToolCall({
          id: chunk.toolCallId,
          sessionId,
          tool: chunk.toolName,
          ...this.originFor(toolOrigins, chunk.toolName),
          input: chunk.input,
          status: 'failed',
          startedAt: this.now(),
          completedAt: this.now(),
          error: this.redactError(chunk.errorText),
          evidenceIds: [],
        });
        // The not-executed row is already terminal with its own parse error; a
        // later cancel/fail sweep must not overwrite it with a generic error.
        known.delete(chunk.toolCallId);
        return;
      }

      case 'tool-approval-request': {
        const call = known.get(chunk.toolCallId);
        this.repository.saveToolCall({
          id: chunk.toolCallId,
          sessionId,
          tool: call?.tool ?? UNKNOWN_TOOL,
          ...this.originFor(toolOrigins, call?.tool ?? UNKNOWN_TOOL),
          input: call?.input ?? chunk.inputSchemaInput ?? null,
          status: 'pending',
          evidenceIds: [],
        });
        return;
      }

      case 'tool-output-available': {
        // A preliminary result is an intermediate preview, not the outcome:
        // keep the call running and in the known map until the final chunk.
        if (chunk.preliminary === true) return;
        const call = known.get(chunk.toolCallId);
        this.repository.saveToolCall({
          id: chunk.toolCallId,
          sessionId,
          tool: call?.tool ?? UNKNOWN_TOOL,
          ...this.originFor(toolOrigins, call?.tool ?? UNKNOWN_TOOL),
          input: call?.input ?? null,
          output: chunk.output,
          status: 'succeeded',
          completedAt: this.now(),
          evidenceIds: [],
        });
        known.delete(chunk.toolCallId);
        return;
      }

      case 'tool-output-error': {
        const call = known.get(chunk.toolCallId);
        this.repository.saveToolCall({
          id: chunk.toolCallId,
          sessionId,
          tool: call?.tool ?? UNKNOWN_TOOL,
          ...this.originFor(toolOrigins, call?.tool ?? UNKNOWN_TOOL),
          input: call?.input ?? null,
          status: 'failed',
          completedAt: this.now(),
          error: this.redactError(chunk.errorText),
          evidenceIds: [],
        });
        known.delete(chunk.toolCallId);
        return;
      }

      case 'tool-output-denied': {
        const call = known.get(chunk.toolCallId);
        this.repository.saveToolCall({
          id: chunk.toolCallId,
          sessionId,
          tool: call?.tool ?? UNKNOWN_TOOL,
          ...this.originFor(toolOrigins, call?.tool ?? UNKNOWN_TOOL),
          input: call?.input ?? null,
          status: 'cancelled',
          completedAt: this.now(),
          error: 'tool call denied',
          evidenceIds: [],
        });
        known.delete(chunk.toolCallId);
        return;
      }

      default:
        return;
    }
  }

  private ensureSession(sessionId: string, messages: readonly Record<string, unknown>[]): void {
    const existing = this.repository.getSession(sessionId);
    if (existing !== undefined) {
      // A new run reopens the session; goal/metadata/createdAt are preserved.
      this.repository.saveSession({ ...existing, status: 'active', updatedAt: this.now() });
      return;
    }
    this.repository.saveSession({
      id: sessionId,
      goal: goalFromMessages(messages),
      status: 'active',
      createdAt: this.now(),
      metadata: {},
    });
  }

  /**
   * Upserts the newest user message. Other input roles (assistant/system/tool)
   * are not written here: assistant output is persisted from `onEnd` and the
   * renderer owns system/tool rows.
   */
  private persistLastUserMessage(
    sessionId: string,
    messages: readonly Record<string, unknown>[],
  ): void {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message === undefined || message['role'] !== 'user') continue;

      const parts = asParts(message['parts']);
      const rawId = message['id'];
      const id = typeof rawId === 'string' && rawId.length > 0 ? rawId : generateId();

      this.repository.saveMessage({
        id,
        sessionId,
        role: 'user',
        content: textOfParts(parts),
        createdAt: this.now(),
        ...(parts.length === 0 ? {} : { parts }),
      });
      return;
    }
  }

  private saveSessionStatus(sessionId: string, status: AgentSessionStatus): void {
    // Never recreate a deleted session just to record a late terminal status.
    if (this.deletedSessions.has(sessionId)) return;

    const existing = this.repository.getSession(sessionId);
    const timestamp = this.now();

    if (existing === undefined) {
      this.repository.saveSession({
        id: sessionId,
        goal: DEFAULT_GOAL,
        status,
        createdAt: timestamp,
        metadata: {},
      });
      return;
    }

    this.repository.saveSession({ ...existing, status, updatedAt: timestamp });
  }

  private releaseRun(runId: string, sessionId: string): void {
    this.streams.close(runId);
    this.streams.dispose(runId);
    this.controllers.delete(runId);
    if (this.activeRunBySession.get(sessionId) === runId) {
      this.activeRunBySession.delete(sessionId);
    }
  }
}

/** UI-message metadata emitted on the stream's finish part. */
function usageMetadata(
  usage: LanguageModelUsage,
  modelId: string | undefined,
): Record<string, number | string> {
  const metadata: Record<string, number | string> = { createdAt: Date.now() };
  if (usage.totalTokens !== undefined) metadata['totalTokens'] = usage.totalTokens;
  if (usage.inputTokens !== undefined) metadata['inputTokens'] = usage.inputTokens;
  if (usage.outputTokens !== undefined) metadata['outputTokens'] = usage.outputTokens;
  if (modelId !== undefined && modelId.length > 0) metadata['model'] = modelId;
  return metadata;
}

/** Picks the usage fields out of arbitrary message metadata. */
function readUsageMetadata(metadata: unknown, fallbackModelId: string | undefined): JsonObject {
  if (!isRecord(metadata)) return {};

  const usage: JsonObject = {};
  for (const key of ['totalTokens', 'inputTokens', 'outputTokens'] as const) {
    const value = metadata[key];
    if (typeof value === 'number' && Number.isFinite(value)) {
      usage[key] = value;
    }
  }

  const model = metadata['model'];
  if (typeof model === 'string' && model.length > 0) {
    usage['model'] = model;
  } else if (fallbackModelId !== undefined && fallbackModelId.length > 0) {
    usage['model'] = fallbackModelId;
  }

  const createdAt = metadata['createdAt'];
  if (typeof createdAt === 'number' && Number.isFinite(createdAt)) {
    usage['createdAt'] = createdAt;
  }

  return usage;
}

function hasPendingApproval(parts: UIMessage['parts']): boolean {
  return parts.some((part) => isToolUIPart(part) && part.state === 'approval-requested');
}

/**
 * True when a call observed live in this run is still unsettled. Seeded
 * historical ids are excluded: their rows belong to earlier runs and must not
 * turn a new completed run into a failure.
 */
function hasLiveUnsettledToolCalls(
  known: ReadonlyMap<string, KnownToolCall>,
  seededIds: ReadonlySet<string>,
): boolean {
  for (const id of known.keys()) {
    if (!seededIds.has(id)) return true;
  }
  return false;
}

/**
 * Redacts the free-text error of every `output-error` tool part before the
 * assistant message is persisted. The persisted parts are replayed to the
 * renderer by the history route, so they need the same scrub as the live
 * chunk; provider-executed tools never pass through `onError`.
 */
function redactToolErrorParts(
  parts: UIMessage['parts'],
  redact: (error: unknown) => string,
): UIMessage['parts'] {
  return parts.map((part) =>
    isToolUIPart(part) && part.state === 'output-error'
      ? { ...part, errorText: redact(part.errorText) }
      : part,
  );
}

/**
 * Copies a stream chunk with a redacted `errorText` when it is a tool error,
 * leaving every other chunk untouched. This is the only scrub provider-executed
 * tool failures get (they bypass the stream's `onError` callback).
 */
function redactToolErrorChunk(
  chunk: UIMessageChunk,
  redact: (error: unknown) => string,
): UIMessageChunk {
  if (chunk.type === 'tool-output-error' || chunk.type === 'tool-input-error') {
    return { ...chunk, errorText: redact(chunk.errorText) };
  }
  return chunk;
}

/**
 * Seeds the known-call map from the history the renderer sent, so a resumed run
 * that starts from an answered approval (no `tool-input-available` chunk) still
 * attributes its `tool-output-*` chunk to the real tool and input.
 *
 * Parts that already carry an outcome are skipped: their rows are durable and
 * a new run has no business rewriting them. Every seeded id is also recorded in
 * `seededIds` so the run-end sweep skips it even when the part was non-terminal
 * (e.g. an approval the user never answered).
 */
function seedKnownToolCalls(messages: readonly Record<string, unknown>[]): SeededToolCalls {
  const known = new Map<string, KnownToolCall>();
  const seededIds = new Set<string>();

  for (const message of messages) {
    for (const part of asParts(message['parts'])) {
      if (typeof part !== 'object' || part === null) continue;
      const record = part as Record<string, unknown>;
      const type = record['type'];
      const toolCallId = record['toolCallId'];
      if (typeof type !== 'string' || typeof toolCallId !== 'string') continue;

      const state = record['state'];
      if (typeof state === 'string' && TERMINAL_TOOL_STATES.has(state)) continue;

      let tool: string | undefined;
      if (type === 'dynamic-tool') {
        const name = record['toolName'];
        tool = typeof name === 'string' && name.length > 0 ? name : undefined;
      } else if (type.startsWith('tool-') && type.length > 'tool-'.length) {
        tool = type.slice('tool-'.length);
      }
      if (tool === undefined) continue;

      known.set(toolCallId, { tool, input: record['input'] ?? null });
      seededIds.add(toolCallId);
    }
  }

  return { known, seededIds };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function resolveSessionStatus(
  outcome: UIMessageStreamOutcome,
  flags: { signal: AbortSignal; isAborted: boolean; isCancelled: boolean },
): Exclude<AgentSessionStatus, 'active'> {
  // Cancellation surfaces as either `aborted` or an `AbortError` failure.
  if (flags.signal.aborted) return 'cancelled';

  switch (outcome.status) {
    case 'completed':
      return 'completed';
    case 'aborted':
      return 'cancelled';
    case 'failed':
      return 'failed';
    default:
      // Consumer cancellation before any outcome was declared, or an
      // undeclared stream: never report success.
      return flags.isCancelled || flags.isAborted ? 'cancelled' : 'failed';
  }
}

function toUiMessages(messages: readonly Record<string, unknown>[]): UIMessage[] {
  // The IPC contract keeps messages loose until the AI SDK validates them.
  return messages as unknown as UIMessage[];
}

function asParts(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Concatenates the text parts of a UI message (or plain part array). */
function textOfParts(parts: readonly unknown[]): string {
  const texts: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'object' || part === null) continue;
    const record = part as Record<string, unknown>;
    if (record['type'] === 'text' && typeof record['text'] === 'string') {
      texts.push(record['text']);
    }
  }
  return texts.join('');
}

function goalFromMessages(messages: readonly Record<string, unknown>[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message['role'] !== 'user') continue;
    const text = textOfParts(asParts(message['parts'])).trim();
    if (text.length > 0) return text.slice(0, 200);
  }
  return DEFAULT_GOAL;
}
