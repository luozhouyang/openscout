import type { ResearchTask, ResearchTaskInput, ResearchTaskStep } from '@product-scout/contracts';
import {
  RESEARCH_COLLECTION_KIND,
  type TaskJobRecord,
  TaskJobRepository,
} from '@product-scout/database';
import {
  SqliteTaskStore,
  type CreateStepInput,
  type CreateTaskInput,
  type RecoverTaskOptions,
  type RecoverTaskResult,
  type TaskJob,
  type TaskJobStep,
  type TaskRuntimeFields,
  type TaskStore,
  type UpdateStepInput,
  type UpdateTaskInput,
} from '@product-scout/task-engine';

/** Domain-specialized task store for research/collection tasks. */
export interface ResearchTaskStore extends TaskStore<
  ResearchTask,
  ResearchTaskStep,
  ResearchTaskInput
> {
  /** Research collection tasks, newest first. */
  listTasks(limit?: number): ResearchTask[];
  /** Search-mode tasks used as keyword-backfill sources. */
  listSearchTasks(): ResearchTask[];
  /** Deletes a research task and its generic steps/events; returns false if absent. */
  deleteTask(id: string): boolean;
}

export interface SqliteResearchTaskStoreOptions {
  /** Clock used for due-time checks and claim timestamps; defaults to the system clock. */
  now?: () => Date;
}

interface ResearchTaskPayload {
  input: ResearchTaskInput;
  platforms: string[];
  runId?: string | null | undefined;
}

/**
 * SQLite-backed research task store over the generic task engine tables.
 *
 * Research tasks are stored in `task_jobs` with kind
 * `research.collection`; their domain input, platforms and optional run link
 * live in `payload_json`. Lifecycle transitions, leases, runtime fields and
 * recovery are delegated to the generic `SqliteTaskStore`.
 */
export class SqliteResearchTaskStore implements ResearchTaskStore {
  private readonly tasks: SqliteTaskStore;
  private readonly jobs: TaskJobRepository;

  constructor(
    db: ConstructorParameters<typeof SqliteTaskStore>[0],
    options: SqliteResearchTaskStoreOptions = {},
  ) {
    this.tasks = new SqliteTaskStore(db, options);
    this.jobs = new TaskJobRepository(db);
  }

  createTask(input: CreateTaskInput<ResearchTaskInput>): ResearchTask {
    return toResearchTask(this.tasks.createTask(this.createInput(input)));
  }

  createTaskWithSteps(
    input: CreateTaskInput<ResearchTaskInput>,
    steps: CreateStepInput[],
  ): ResearchTask {
    return toResearchTask(this.tasks.createTaskWithSteps(this.createInput(input), steps));
  }

  getTask(id: string): ResearchTask | undefined {
    const job = this.tasks.getTask(id);
    return job !== undefined && job.kind === RESEARCH_COLLECTION_KIND
      ? toResearchTask(job)
      : undefined;
  }

  updateTask(id: string, patch: UpdateTaskInput<ResearchTaskInput>): void {
    const next: UpdateTaskInput<unknown> = {
      ...(patch.kind === undefined ? {} : { kind: patch.kind }),
      ...(patch.name === undefined ? {} : { name: patch.name }),
      ...(patch.status === undefined ? {} : { status: patch.status }),
      ...(patch.progress === undefined ? {} : { progress: patch.progress }),
      ...(patch.startedAt === undefined ? {} : { startedAt: patch.startedAt }),
      ...(patch.completedAt === undefined ? {} : { completedAt: patch.completedAt }),
      ...taskRuntimeFields(patch),
    };

    if (patch.input !== undefined || patch.platforms !== undefined) {
      const existing = this.tasks.getTask(id);
      const existingPayload = decodePayload(existing?.input);
      const nextInput = patch.input ?? existingPayload.input;
      const nextPlatforms =
        readPlatforms(patch) ?? existingPayload.platforms ?? nextInput.platforms ?? [];
      next.input = encodePayload(nextInput, nextPlatforms, existingPayload.runId);
    }

    this.tasks.updateTask(id, next);
  }

  createStep(input: CreateStepInput): ResearchTaskStep {
    return toResearchStep(this.tasks.createStep(input));
  }

  updateStep(id: string, patch: UpdateStepInput): void {
    this.tasks.updateStep(id, patch);
  }

  listSteps(taskId: string): ResearchTaskStep[] {
    return this.tasks.listSteps(taskId).map(toResearchStep);
  }

  claimNextStep(taskId?: string): ResearchTaskStep | undefined {
    const step = this.tasks.claimNextStep(taskId);
    return step === undefined ? undefined : toResearchStep(step);
  }

  listRunnableTasks(limit = 100, offset = 0): ResearchTask[] {
    const safeLimit = toNonNegativeInteger(limit, 100);
    const safeOffset = toNonNegativeInteger(offset, 0);
    return this.tasks
      .listRunnableTasks(2_147_483_647, 0)
      .filter((job) => job.kind === RESEARCH_COLLECTION_KIND)
      .slice(safeOffset, safeOffset + safeLimit)
      .map(toResearchTask);
  }

  recoverTask(taskId: string, options: RecoverTaskOptions = {}): RecoverTaskResult {
    return this.tasks.recoverTask(taskId, options);
  }

  listTasks(limit = 100): ResearchTask[] {
    return this.jobs
      .listJobs({ kind: RESEARCH_COLLECTION_KIND, limit })
      .map(toResearchTaskFromRecord);
  }

  listSearchTasks(): ResearchTask[] {
    return this.jobs
      .listJobs({ kind: RESEARCH_COLLECTION_KIND })
      .map(toResearchTaskFromRecord)
      .filter((task) => task.input.mode === 'search');
  }

  deleteTask(id: string): boolean {
    const existing = this.jobs.findJob(id, { kind: RESEARCH_COLLECTION_KIND });
    return existing === undefined ? false : this.jobs.deleteJob(id);
  }

  private createInput(input: CreateTaskInput<ResearchTaskInput>): CreateTaskInput<unknown> {
    const platforms = readPlatforms(input) ?? input.input.platforms ?? [];
    const payload = encodePayload(input.input, platforms, readRunId(input));

    return {
      ...input,
      kind: RESEARCH_COLLECTION_KIND,
      input: payload,
      ...taskRuntimeFields(input),
    };
  }
}

function toResearchTaskFromRecord(record: TaskJobRecord): ResearchTask {
  return toResearchTask({
    id: record.id,
    kind: record.kind,
    name: record.name,
    status: record.status,
    input: record.payload,
    progress: record.progress,
    ...(record.startedAt === undefined ? {} : { startedAt: record.startedAt }),
    ...(record.completedAt === undefined ? {} : { completedAt: record.completedAt }),
    createdAt: record.createdAt,
    ...(record.lastFailure === undefined
      ? {}
      : { lastFailure: record.lastFailure as ResearchTask['lastFailure'] }),
    ...(record.lastStage === undefined ? {} : { lastStage: record.lastStage }),
    ...(record.lastProgressMessage === undefined
      ? {}
      : { lastProgressMessage: record.lastProgressMessage }),
    ...(record.lastActivityAt === undefined ? {} : { lastActivityAt: record.lastActivityAt }),
    ...(record.nextAttemptAt === undefined ? {} : { nextAttemptAt: record.nextAttemptAt }),
    attemptCount: record.attemptCount,
    ...(record.leaseOwner === undefined ? {} : { leaseOwner: record.leaseOwner }),
    ...(record.leaseExpiresAt === undefined ? {} : { leaseExpiresAt: record.leaseExpiresAt }),
    ...(record.heartbeatAt === undefined ? {} : { heartbeatAt: record.heartbeatAt }),
  });
}

function toResearchTask(job: TaskJob): ResearchTask {
  const payload = decodePayload(job.input);

  return {
    id: job.id,
    name: job.name,
    status: job.status,
    input: payload.input,
    platforms: payload.platforms,
    progress: job.progress ?? 0,
    startedAt: job.startedAt ?? undefined,
    completedAt: job.completedAt ?? undefined,
    createdAt: job.createdAt ?? new Date().toISOString(),
    lastFailure: job.lastFailure as ResearchTask['lastFailure'] | undefined,
    lastStage: job.lastStage ?? undefined,
    lastProgressMessage: job.lastProgressMessage ?? undefined,
    lastActivityAt: job.lastActivityAt ?? undefined,
    nextAttemptAt: job.nextAttemptAt ?? undefined,
    attemptCount: job.attemptCount,
  };
}

function toResearchStep(step: TaskJobStep): ResearchTaskStep {
  return {
    id: step.id,
    taskId: step.taskId,
    name: step.name,
    status: step.status,
    input: step.input,
    output: step.output,
    startedAt: step.startedAt ?? undefined,
    completedAt: step.completedAt ?? undefined,
    error: step.error ?? undefined,
    errorCode: step.errorCode ?? undefined,
    failure: step.failure as ResearchTaskStep['failure'] | undefined,
    retryCount: step.retryCount ?? 0,
  };
}

function encodePayload(
  input: ResearchTaskInput,
  platforms: string[],
  runId?: string | null,
): ResearchTaskPayload {
  return {
    input,
    platforms,
    ...(runId === undefined ? {} : { runId }),
  };
}

function decodePayload(value: unknown): ResearchTaskPayload {
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const rawInput = record['input'];
  const input = (
    rawInput !== undefined && rawInput !== null ? rawInput : { goal: '', platforms: [] }
  ) as ResearchTaskInput;
  const rawPlatforms = record['platforms'];
  const platforms = Array.isArray(rawPlatforms)
    ? rawPlatforms.filter((platform): platform is string => typeof platform === 'string')
    : Array.isArray(input.platforms)
      ? input.platforms.filter((platform): platform is string => typeof platform === 'string')
      : [];
  const rawRunId = record['runId'];
  const runId =
    typeof rawRunId === 'string' || rawRunId === null ? (rawRunId as string | null) : undefined;

  return encodePayload(input, platforms, runId);
}

function readPlatforms(input: unknown): string[] | undefined {
  const platforms = (input as Record<string, unknown>)['platforms'];
  return Array.isArray(platforms)
    ? platforms.filter((value): value is string => typeof value === 'string')
    : undefined;
}

function readRunId(input: unknown): string | null | undefined {
  const runId = (input as Record<string, unknown>)['runId'];
  return typeof runId === 'string' || runId === null ? (runId as string | null) : undefined;
}

function taskRuntimeFields(
  input: CreateTaskInput<ResearchTaskInput> | UpdateTaskInput<ResearchTaskInput>,
): TaskRuntimeFields {
  return {
    lastFailure: input.lastFailure,
    lastStage: input.lastStage,
    lastProgressMessage: input.lastProgressMessage,
    lastActivityAt: input.lastActivityAt,
    nextAttemptAt: input.nextAttemptAt,
    attemptCount: input.attemptCount,
    leaseOwner: input.leaseOwner,
    leaseExpiresAt: input.leaseExpiresAt,
    heartbeatAt: input.heartbeatAt,
  };
}

function toNonNegativeInteger(value: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }

  return Math.max(0, Math.floor(value));
}
