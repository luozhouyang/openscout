/**
 * Session memory (spec §13.2).
 *
 * Persists the three records the agent needs to resume: `agent_sessions`,
 * `agent_messages` and `agent_tool_calls`. Storage is an injected port so the
 * desktop composition root can bind it to SQLite later without this package
 * depending on the database package.
 */

import {
  AgentMessageSchema,
  AgentSessionSchema,
  AgentToolCallSchema,
  type AgentMessage,
  type AgentMessageRole,
  type AgentSession,
  type AgentSessionStatus,
  type AgentToolCall,
  type AgentToolCallStatus,
  type JsonObject,
} from '@openscout/contracts';
import { AppError, nowIso } from '@openscout/shared';

type MaybePromise<T> = T | Promise<T>;

/**
 * Storage port. Table mapping: `saveSession`/`getSession`/`listSessions` →
 * `agent_sessions`, messages → `agent_messages`, tool calls →
 * `agent_tool_calls`.
 */
export interface AgentMemoryStore {
  saveSession(session: AgentSession): MaybePromise<void>;
  getSession(id: string): MaybePromise<AgentSession | undefined>;
  listSessions(): MaybePromise<readonly AgentSession[]>;
  saveMessage(message: AgentMessage): MaybePromise<void>;
  listMessages(sessionId: string): MaybePromise<readonly AgentMessage[]>;
  saveToolCall(call: AgentToolCall): MaybePromise<void>;
  getToolCall(id: string): MaybePromise<AgentToolCall | undefined>;
  listToolCalls(sessionId: string): MaybePromise<readonly AgentToolCall[]>;
}

/** In-memory implementation used by tests and by short-lived in-process runs. */
export class InMemoryAgentMemoryStore implements AgentMemoryStore {
  private readonly sessions = new Map<string, AgentSession>();
  private readonly messages = new Map<string, AgentMessage[]>();
  private readonly toolCalls = new Map<string, AgentToolCall>();

  saveSession(session: AgentSession): void {
    this.sessions.set(session.id, session);
  }

  getSession(id: string): AgentSession | undefined {
    return this.sessions.get(id);
  }

  listSessions(): readonly AgentSession[] {
    return [...this.sessions.values()];
  }

  saveMessage(message: AgentMessage): void {
    const existing = this.messages.get(message.sessionId) ?? [];
    existing.push(message);
    this.messages.set(message.sessionId, existing);
  }

  listMessages(sessionId: string): readonly AgentMessage[] {
    return [...(this.messages.get(sessionId) ?? [])];
  }

  saveToolCall(call: AgentToolCall): void {
    this.toolCalls.set(call.id, call);
  }

  getToolCall(id: string): AgentToolCall | undefined {
    return this.toolCalls.get(id);
  }

  listToolCalls(sessionId: string): readonly AgentToolCall[] {
    return [...this.toolCalls.values()].filter((call) => call.sessionId === sessionId);
  }
}

export interface SessionMemoryOptions {
  store?: AgentMemoryStore;
  generateId?: () => string;
  now?: () => string;
}

export interface AppendMessageOptions {
  id?: string;
  toolCallId?: string;
}

export interface RecordToolCallInput {
  id?: string;
  sessionId: string;
  tool: string;
  input: unknown;
  evidenceIds?: readonly string[];
  startedAt?: string;
}

export interface FinishToolCallInput {
  status: Extract<AgentToolCallStatus, 'succeeded' | 'failed' | 'cancelled'>;
  output?: unknown;
  error?: string;
}

export interface SessionSnapshot {
  session: AgentSession;
  messages: AgentMessage[];
  toolCalls: AgentToolCall[];
}

export class SessionMemory {
  private readonly store: AgentMemoryStore;
  private readonly generateId: () => string;
  private readonly now: () => string;

  constructor(options: SessionMemoryOptions = {}) {
    this.store = options.store ?? new InMemoryAgentMemoryStore();
    this.generateId = options.generateId ?? (() => globalThis.crypto.randomUUID());
    this.now = options.now ?? nowIso;
  }

  async createSession(goal: string, metadata: JsonObject = {}): Promise<AgentSession> {
    const session = AgentSessionSchema.parse({
      id: this.generateId(),
      goal,
      status: 'active',
      createdAt: this.now(),
      metadata,
    });
    await this.store.saveSession(session);
    return session;
  }

  async getSession(sessionId: string): Promise<AgentSession | undefined> {
    return this.store.getSession(sessionId);
  }

  async listSessions(): Promise<AgentSession[]> {
    return [...(await this.store.listSessions())];
  }

  async resume(sessionId: string): Promise<SessionSnapshot> {
    const session = await this.store.getSession(sessionId);
    if (session === undefined) {
      throw new AppError('AGENT_ERROR', `agent session not found: ${sessionId}`, {
        context: { sessionId },
      });
    }
    return {
      session,
      messages: [...(await this.store.listMessages(sessionId))],
      toolCalls: [...(await this.store.listToolCalls(sessionId))],
    };
  }

  async appendMessage(
    sessionId: string,
    role: AgentMessageRole,
    content: string,
    options: AppendMessageOptions = {},
  ): Promise<AgentMessage> {
    await this.requireSession(sessionId);
    const message = AgentMessageSchema.parse({
      id: options.id ?? this.generateId(),
      sessionId,
      role,
      content,
      ...(options.toolCallId === undefined ? {} : { toolCallId: options.toolCallId }),
      createdAt: this.now(),
    });
    await this.store.saveMessage(message);
    return message;
  }

  async listMessages(sessionId: string): Promise<AgentMessage[]> {
    return [...(await this.store.listMessages(sessionId))];
  }

  async recordToolCall(input: RecordToolCallInput): Promise<AgentToolCall> {
    await this.requireSession(input.sessionId);
    const call = AgentToolCallSchema.parse({
      id: input.id ?? this.generateId(),
      sessionId: input.sessionId,
      tool: input.tool,
      input: input.input,
      status: 'running',
      startedAt: input.startedAt ?? this.now(),
      evidenceIds: [...(input.evidenceIds ?? [])],
    });
    await this.store.saveToolCall(call);
    return call;
  }

  async finishToolCall(callId: string, input: FinishToolCallInput): Promise<AgentToolCall> {
    const existing = await this.store.getToolCall(callId);
    if (existing === undefined) {
      throw new AppError('AGENT_ERROR', `agent tool call not found: ${callId}`, {
        context: { callId },
      });
    }
    const call = AgentToolCallSchema.parse({
      ...existing,
      status: input.status,
      completedAt: this.now(),
      ...(input.output === undefined ? {} : { output: input.output }),
      ...(input.error === undefined ? {} : { error: input.error }),
    });
    await this.store.saveToolCall(call);
    return call;
  }

  async listToolCalls(sessionId: string): Promise<AgentToolCall[]> {
    return [...(await this.store.listToolCalls(sessionId))];
  }

  /**
   * Settles every tool call still marked `running` for a session. Used when a
   * run ends (cancel/fail) so resume never shows a permanently running call.
   */
  async finishRunningToolCalls(
    sessionId: string,
    status: Extract<AgentToolCallStatus, 'succeeded' | 'failed' | 'cancelled'>,
    error?: string,
  ): Promise<AgentToolCall[]> {
    const calls = await this.store.listToolCalls(sessionId);
    const finished: AgentToolCall[] = [];
    for (const call of calls) {
      if (call.status !== 'running') {
        continue;
      }
      finished.push(
        await this.finishToolCall(call.id, {
          status,
          ...(error === undefined ? {} : { error }),
        }),
      );
    }
    return finished;
  }

  async markSessionStatus(sessionId: string, status: AgentSessionStatus): Promise<AgentSession> {
    const session = await this.requireSession(sessionId);
    const updated = AgentSessionSchema.parse({
      ...session,
      status,
      updatedAt: this.now(),
    });
    await this.store.saveSession(updated);
    return updated;
  }

  async attachPlan(sessionId: string, planId: string): Promise<AgentSession> {
    const session = await this.requireSession(sessionId);
    const updated = AgentSessionSchema.parse({
      ...session,
      planId,
      updatedAt: this.now(),
    });
    await this.store.saveSession(updated);
    return updated;
  }

  private async requireSession(sessionId: string): Promise<AgentSession> {
    const session = await this.store.getSession(sessionId);
    if (session === undefined) {
      throw new AppError('AGENT_ERROR', `agent session not found: ${sessionId}`, {
        context: { sessionId },
      });
    }
    return session;
  }
}
