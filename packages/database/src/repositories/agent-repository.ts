import { asc, eq } from 'drizzle-orm';

import type { AgentMessage, AgentSession, AgentToolCall, JsonObject } from '@openscout/contracts';

import type { DatabaseClient } from '../client.ts';
import { agentMessages, agentSessions, agentToolCalls, skillExecutions } from '../schema/index.ts';
import { nowIso, parseJson, stringifyJson } from './json.ts';

type AgentSessionRow = typeof agentSessions.$inferSelect;
type AgentMessageRow = typeof agentMessages.$inferSelect;
type AgentToolCallRow = typeof agentToolCalls.$inferSelect;

function toSession(row: AgentSessionRow): AgentSession {
  return {
    id: row.id,
    goal: row.goal,
    status: row.status as AgentSession['status'],
    ...(row.planId === null ? {} : { planId: row.planId }),
    createdAt: row.createdAt,
    ...(row.updatedAt === null ? {} : { updatedAt: row.updatedAt }),
    metadata: parseJson<JsonObject>(row.metadataJson, {}),
  };
}

function toMessage(row: AgentMessageRow): AgentMessage {
  const parts = row.partsJson === null ? undefined : parseJson<unknown>(row.partsJson, undefined);
  return {
    id: row.id,
    sessionId: row.sessionId,
    role: row.role as AgentMessage['role'],
    content: row.content,
    ...(row.toolCallId === null ? {} : { toolCallId: row.toolCallId }),
    ...(Array.isArray(parts) ? { parts } : {}),
    createdAt: row.createdAt,
  };
}

function toToolCall(row: AgentToolCallRow): AgentToolCall {
  return {
    id: row.id,
    sessionId: row.sessionId,
    tool: row.tool,
    ...(row.serverId === null ? {} : { serverId: row.serverId }),
    ...(row.originalTool === null ? {} : { originalTool: row.originalTool }),
    input: parseJson<unknown>(row.inputJson, {}),
    ...(row.outputJson === null ? {} : { output: parseJson<unknown>(row.outputJson, null) }),
    status: row.status as AgentToolCall['status'],
    ...(row.startedAt === null ? {} : { startedAt: row.startedAt }),
    ...(row.completedAt === null ? {} : { completedAt: row.completedAt }),
    ...(row.error === null ? {} : { error: row.error }),
    evidenceIds: parseJson<string[]>(row.evidenceIdsJson, []),
  };
}

export class AgentRepository {
  constructor(private readonly db: DatabaseClient) {}

  saveSession(session: AgentSession): void {
    this.db
      .insert(agentSessions)
      .values({
        id: session.id,
        goal: session.goal,
        status: session.status,
        planId: session.planId ?? null,
        metadataJson: stringifyJson(session.metadata),
        createdAt: session.createdAt,
        updatedAt: session.updatedAt ?? null,
      })
      .onConflictDoUpdate({
        target: agentSessions.id,
        set: {
          status: session.status,
          planId: session.planId ?? null,
          metadataJson: stringifyJson(session.metadata),
          updatedAt: session.updatedAt ?? nowIso(),
        },
      })
      .run();
  }

  listSessions(): AgentSession[] {
    return this.db
      .select()
      .from(agentSessions)
      .orderBy(asc(agentSessions.createdAt))
      .all()
      .map(toSession);
  }

  getSession(sessionId: string): AgentSession | undefined {
    const row = this.db.select().from(agentSessions).where(eq(agentSessions.id, sessionId)).get();
    return row === undefined ? undefined : toSession(row);
  }

  /** Renames a session's goal and stamps `updatedAt`; `undefined` when absent. */
  updateSessionGoal(sessionId: string, goal: string): AgentSession | undefined {
    const result = this.db
      .update(agentSessions)
      .set({ goal, updatedAt: nowIso() })
      .where(eq(agentSessions.id, sessionId))
      .run();
    return result.changes === 0 ? undefined : this.getSession(sessionId);
  }

  /**
   * Deletes a session together with its tool calls, messages and skill
   * executions in one transaction. Idempotent: deleting an absent session is a
   * no-op that returns `false`.
   */
  deleteSession(sessionId: string): boolean {
    return this.db.transaction((tx) => {
      tx.delete(agentToolCalls).where(eq(agentToolCalls.sessionId, sessionId)).run();
      tx.delete(agentMessages).where(eq(agentMessages.sessionId, sessionId)).run();
      tx.delete(skillExecutions).where(eq(skillExecutions.sessionId, sessionId)).run();
      return tx.delete(agentSessions).where(eq(agentSessions.id, sessionId)).run().changes > 0;
    });
  }

  saveMessage(message: AgentMessage): void {
    this.db
      .insert(agentMessages)
      .values({
        id: message.id,
        sessionId: message.sessionId,
        role: message.role,
        content: message.content,
        toolCallId: message.toolCallId ?? null,
        partsJson: message.parts === undefined ? null : stringifyJson(message.parts),
        createdAt: message.createdAt,
      })
      .onConflictDoUpdate({
        target: agentMessages.id,
        set: {
          content: message.content,
          ...(message.parts === undefined ? {} : { partsJson: stringifyJson(message.parts) }),
        },
      })
      .run();
  }

  listMessages(sessionId: string): AgentMessage[] {
    return this.db
      .select()
      .from(agentMessages)
      .where(eq(agentMessages.sessionId, sessionId))
      .orderBy(asc(agentMessages.createdAt), asc(agentMessages.id))
      .all()
      .map(toMessage);
  }

  saveToolCall(call: AgentToolCall): void {
    this.db
      .insert(agentToolCalls)
      .values({
        id: call.id,
        sessionId: call.sessionId,
        tool: call.tool,
        serverId: call.serverId ?? null,
        originalTool: call.originalTool ?? null,
        inputJson: stringifyJson(call.input),
        outputJson: call.output === undefined ? null : stringifyJson(call.output),
        status: call.status,
        startedAt: call.startedAt ?? null,
        completedAt: call.completedAt ?? null,
        error: call.error ?? null,
        evidenceIdsJson: stringifyJson(call.evidenceIds),
        createdAt: call.startedAt ?? nowIso(),
      })
      .onConflictDoUpdate({
        target: agentToolCalls.id,
        set: {
          outputJson: call.output === undefined ? null : stringifyJson(call.output),
          status: call.status,
          completedAt: call.completedAt ?? null,
          error: call.error ?? null,
          evidenceIdsJson: stringifyJson(call.evidenceIds),
          serverId: call.serverId ?? null,
          originalTool: call.originalTool ?? null,
        },
      })
      .run();
  }

  listToolCalls(sessionId: string): AgentToolCall[] {
    return this.db
      .select()
      .from(agentToolCalls)
      .where(eq(agentToolCalls.sessionId, sessionId))
      .orderBy(asc(agentToolCalls.createdAt))
      .all()
      .map(toToolCall);
  }
}
