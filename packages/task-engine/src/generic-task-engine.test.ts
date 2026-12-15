import { describe, expect, it } from 'vitest';

import { TaskExecutor } from './executor.ts';
import type {
  CreateStepInput,
  CreateTaskInput,
  RecoverTaskOptions,
  RecoverTaskResult,
  TaskStore,
  UpdateStepInput,
  UpdateTaskInput,
} from './persistence/task-store.ts';
import { recoverTasks } from './recovery.ts';
import { TaskScheduler } from './scheduler.ts';
import { transition } from './state-machine.ts';
import type { TaskEntity, TaskStatus, TaskStepEntity } from './types.ts';

interface TestInput {
  label: string;
}

const NON_TERMINAL: ReadonlySet<TaskStatus> = new Set([
  'pending',
  'running',
  'waiting_for_browser',
  'paused',
  'retry_scheduled',
  'blocked',
]);

class InMemoryTaskStore implements TaskStore<TaskEntity, TaskStepEntity, TestInput> {
  private readonly tasks = new Map<string, TaskEntity>();
  private readonly steps = new Map<string, TaskStepEntity>();

  createTask(input: CreateTaskInput<TestInput>): TaskEntity {
    const task: TaskEntity = {
      id: input.id,
      status: input.status ?? 'pending',
      ...(input.progress === undefined ? {} : { progress: input.progress }),
      ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
      ...(input.completedAt === undefined ? {} : { completedAt: input.completedAt }),
      ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
      ...(input.lastFailure == null ? {} : { lastFailure: input.lastFailure }),
      ...(input.nextAttemptAt == null ? {} : { nextAttemptAt: input.nextAttemptAt }),
      ...(input.attemptCount === undefined ? {} : { attemptCount: input.attemptCount }),
    };
    this.tasks.set(task.id, task);
    return task;
  }

  createTaskWithSteps(input: CreateTaskInput<TestInput>, steps: CreateStepInput[]): TaskEntity {
    const task = this.createTask(input);
    for (const step of steps) {
      this.createStep(step);
    }
    return task;
  }

  getTask(id: string): TaskEntity | undefined {
    return this.tasks.get(id);
  }

  updateTask(id: string, patch: UpdateTaskInput<TestInput>): void {
    const current = this.tasks.get(id);
    if (current === undefined) {
      return;
    }
    if (patch.status !== undefined) {
      transition(current.status, patch.status);
    }
    const next: TaskEntity = { ...current };
    if (patch.status !== undefined) next.status = patch.status;
    if (patch.progress !== undefined) next.progress = patch.progress;
    if (patch.startedAt !== undefined) next.startedAt = patch.startedAt;
    if (patch.completedAt !== undefined) next.completedAt = patch.completedAt;
    if (patch.lastFailure === null) delete next.lastFailure;
    else if (patch.lastFailure !== undefined) next.lastFailure = patch.lastFailure;
    if (patch.nextAttemptAt === null) delete next.nextAttemptAt;
    else if (patch.nextAttemptAt !== undefined) next.nextAttemptAt = patch.nextAttemptAt;
    if (patch.attemptCount !== undefined) next.attemptCount = patch.attemptCount;
    this.tasks.set(id, next);
  }

  createStep(input: CreateStepInput): TaskStepEntity {
    const step: TaskStepEntity = {
      id: input.id,
      taskId: input.taskId,
      name: input.name,
      status: input.status ?? 'pending',
      ...(input.input === undefined ? {} : { input: input.input }),
      ...(input.output === undefined ? {} : { output: input.output }),
      ...(input.startedAt === undefined ? {} : { startedAt: input.startedAt }),
      ...(input.completedAt === undefined ? {} : { completedAt: input.completedAt }),
      ...(input.error === undefined ? {} : { error: input.error }),
      ...(input.errorCode == null ? {} : { errorCode: input.errorCode }),
      ...(input.failure == null ? {} : { failure: input.failure }),
      ...(input.retryCount === undefined ? {} : { retryCount: input.retryCount }),
    };
    this.steps.set(step.id, step);
    return step;
  }

  updateStep(id: string, patch: UpdateStepInput): void {
    const current = this.steps.get(id);
    if (current === undefined) {
      return;
    }
    if (patch.status !== undefined) {
      transition(current.status, patch.status);
    }
    const next: TaskStepEntity = { ...current };
    if (patch.name !== undefined) next.name = patch.name;
    if (patch.status !== undefined) next.status = patch.status;
    if (patch.input !== undefined) next.input = patch.input;
    if (patch.output !== undefined) next.output = patch.output;
    if (patch.startedAt !== undefined) next.startedAt = patch.startedAt;
    if (patch.completedAt !== undefined) next.completedAt = patch.completedAt;
    if (patch.error !== undefined) next.error = patch.error;
    if (patch.errorCode === null) delete next.errorCode;
    else if (patch.errorCode !== undefined) next.errorCode = patch.errorCode;
    if (patch.failure === null) delete next.failure;
    else if (patch.failure !== undefined) next.failure = patch.failure;
    if (patch.retryCount !== undefined) next.retryCount = patch.retryCount;
    this.steps.set(id, next);
  }

  listSteps(taskId: string): TaskStepEntity[] {
    return [...this.steps.values()].filter((step) => step.taskId === taskId);
  }

  claimNextStep(taskId?: string): TaskStepEntity | undefined {
    for (const step of this.steps.values()) {
      if (step.status !== 'pending' || (taskId !== undefined && step.taskId !== taskId)) {
        continue;
      }
      const task = this.tasks.get(step.taskId);
      if (task === undefined || !NON_TERMINAL.has(task.status)) {
        continue;
      }
      transition(step.status, 'running');
      const next: TaskStepEntity = { ...step, status: 'running' };
      this.steps.set(step.id, next);
      return next;
    }
    return undefined;
  }

  listRunnableTasks(limit = 100, offset = 0): TaskEntity[] {
    return [...this.tasks.values()]
      .filter((task) => NON_TERMINAL.has(task.status))
      .slice(offset, offset + limit);
  }

  recoverTask(taskId: string, options: RecoverTaskOptions = {}): RecoverTaskResult {
    const task = this.tasks.get(taskId);
    if (task === undefined) {
      return { paused: false, requeuedStepIds: [] };
    }
    const requeuedStepIds: string[] = [];
    for (const step of this.steps.values()) {
      if (step.taskId === taskId && step.status === 'running') {
        this.steps.set(step.id, { ...step, status: 'pending' });
        requeuedStepIds.push(step.id);
      }
    }
    let paused = false;
    if (task.status === 'running') {
      if (options.scheduleRetry === true) {
        transition(task.status, 'retry_scheduled');
        this.tasks.set(taskId, {
          ...task,
          status: 'retry_scheduled',
          nextAttemptAt: options.nextAttemptAt ?? new Date().toISOString(),
        });
      } else {
        transition(task.status, 'paused');
        this.tasks.set(taskId, { ...task, status: 'paused' });
        paused = true;
      }
    }
    return { paused, requeuedStepIds };
  }
}

function seed(store: InMemoryTaskStore, taskId: string, stepId: string): void {
  store.createTask({ id: taskId, name: taskId, input: { label: taskId } });
  store.createStep({ id: stepId, taskId, name: 'work' });
}

describe('generic task engine', () => {
  it('executes and persists a step through a generic TaskStore', async () => {
    const store = new InMemoryTaskStore();
    seed(store, 'task-1', 'step-1');
    const executor = new TaskExecutor(store, new TaskScheduler());
    const task = store.getTask('task-1');
    const step = store.listSteps('task-1')[0];
    if (task === undefined || step === undefined) throw new Error('seed failed');

    const result = await executor.execute(task, step, async () => ({ value: 42 }), {
      maxRetries: 0,
      retryDelayMs: 0,
      resource: 'external_api',
    });

    expect(result).toMatchObject({ ok: true, attempts: 1 });
    expect(store.getTask('task-1')?.status).toBe('running');
    expect(store.listSteps('task-1')[0]).toMatchObject({
      status: 'completed',
      output: { value: 42 },
      retryCount: 0,
    });
  });

  it('persists a failed step without domain-specific types', async () => {
    const store = new InMemoryTaskStore();
    seed(store, 'task-1', 'step-1');
    const executor = new TaskExecutor(store, new TaskScheduler());
    const task = store.getTask('task-1');
    const step = store.listSteps('task-1')[0];
    if (task === undefined || step === undefined) throw new Error('seed failed');

    const result = await executor.execute(
      task,
      step,
      async () => {
        throw new Error('boom');
      },
      { maxRetries: 0, retryDelayMs: 0, resource: 'external_api' },
    );

    expect(result).toMatchObject({ ok: false });
    expect(store.listSteps('task-1')[0]).toMatchObject({
      status: 'failed',
      error: 'boom',
    });
  });

  it('recovers running tasks with a generic TaskStore', async () => {
    const store = new InMemoryTaskStore();
    seed(store, 'task-1', 'step-1');
    store.updateTask('task-1', { status: 'running' });
    store.updateStep('step-1', { status: 'running' });

    const report = await recoverTasks(store, new Date('2026-12-16T00:00:00.000Z'));

    expect(report).toEqual({
      pausedTaskIds: ['task-1'],
      requeuedStepIds: ['step-1'],
      skippedTaskIds: [],
    });
    expect(store.getTask('task-1')?.status).toBe('paused');
    expect(store.listSteps('task-1')[0]?.status).toBe('pending');
  });
});
