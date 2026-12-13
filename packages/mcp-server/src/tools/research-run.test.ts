import { AppError } from '@product-scout/shared';
import { describe, expect, it } from 'vitest';

import { scopeRuns } from '../scoped-runs.ts';
import { createFakeRuns, createFakeServices, testCreatedTask, testRun } from '../testing.ts';
import { createToolRegistry } from './index.ts';

describe('research run tools', () => {
  it('starts a research and returns both ids', async () => {
    const services = createFakeServices();
    const registry = createToolRegistry(services);
    const result = (await registry.call(
      'start_research',
      { goal: 'wall art', platforms: ['etsy'], markets: ['US'] },
      { confirmed: true },
    )) as { status: string; researchId: string; taskId: string };
    expect(result.status).toBe('ok');
    expect(result.researchId).toBe('r1');
    expect(result.taskId).toBe('t1');
  });

  it('accepts an Amazon platform through the research run validator', async () => {
    const services = createFakeServices();
    const created: string[][] = [];
    services.research.create = async (input) => {
      created.push(input.platforms);
      return { ...testCreatedTask, input, platforms: input.platforms };
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'start_research',
      { goal: 'ceramic mug', platforms: ['amazon'], markets: ['US'] },
      { confirmed: true },
    )) as { status: string };

    expect(result.status).toBe('ok');
    expect(created).toEqual([['amazon']]);
  });

  it('returns context gaps as structured affordances', async () => {
    const registry = createToolRegistry(createFakeServices());
    const result = (await registry.call('get_research_context', { researchId: 'r1' }, {})) as {
      status: string;
      gaps: Array<{ next?: { tool: string } }>;
      coverage: { listings: number };
    };
    expect(result.status).toBe('ok');
    expect(result.coverage.listings).toBe(1);
  });

  it('appends a note without requiring confirmation', async () => {
    const services = createFakeServices();
    const registry = createToolRegistry(services);
    await registry.call(
      'note_finding',
      {
        researchId: 'r1',
        kind: 'hypothesis',
        content: 'price gap above $30',
      },
      {},
    );
    expect(services.runs.notes).toHaveLength(1);
  });

  it('refuses publish when the contract fails', async () => {
    const services = createFakeServices();
    const registry = createToolRegistry(services);
    const result = (await registry.call('finalize_research', { researchId: 'r1' }, {})) as {
      status: string;
      warnings: string[];
    };
    expect(result.status).toBe('unsupported');
    expect(result.warnings.join(' ')).toContain('CONTRACT_REFUSED');
  });

  it('maps a missing research run to RESEARCH_NOT_FOUND', async () => {
    const runs = createFakeRuns();
    const services = createFakeServices({
      runs: {
        ...runs,
        getContext: () => {
          throw new AppError('INVALID_INPUT', 'research run not found: missing');
        },
      },
    });
    const registry = createToolRegistry(services);

    await expect(
      registry.call('get_research_context', { researchId: 'missing' }, {}),
    ).rejects.toMatchObject({ code: 'RESEARCH_NOT_FOUND' });
  });

  it('refuses a run owned by another session with RESEARCH_FORBIDDEN', async () => {
    // The fake run belongs to sess-1; this scope runs as sess-2.
    const services = {
      ...createFakeServices(),
      runs: scopeRuns(createFakeRuns(), 'sess-2'),
    };
    const registry = createToolRegistry(services);

    await expect(
      registry.call('get_research_context', { researchId: 'r1' }, {}),
    ).rejects.toMatchObject({ code: 'RESEARCH_FORBIDDEN' });
  });

  it('updates the run objective for an objective note', async () => {
    const services = createFakeServices();
    const objectiveCalls: Array<[string, string]> = [];
    // eslint-disable-next-line typescript/unbound-method -- fake service methods are plain arrows
    const originalUpdateObjective = services.runs.updateObjective;
    services.runs.updateObjective = (researchId, objective) => {
      objectiveCalls.push([researchId, objective]);
      return originalUpdateObjective(researchId, objective);
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'note_finding',
      { researchId: 'r1', kind: 'objective', content: 'garden wall art' },
      {},
    )) as {
      status: string;
      note?: { kind: string; content: string };
      research?: { objective: string };
    };

    expect(objectiveCalls).toEqual([['r1', 'garden wall art']]);
    expect(result.status).toBe('ok');
    expect(result.note).toMatchObject({ kind: 'objective', content: 'garden wall art' });
    expect(result.research?.objective).toBe('garden wall art');
  });

  it('cancels the latest linked task, not an older completed one', async () => {
    const services = createFakeServices();
    services.runs.taskIds.push('t-old', 't-new');
    const cancelled: string[] = [];
    services.research.cancel = async (taskId) => {
      cancelled.push(taskId);
      return { ...testCreatedTask, id: taskId, status: 'cancelled' };
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'cancel_research',
      { researchId: 'r1' },
      { confirmed: true },
    )) as { status: string; taskId?: string };

    expect(cancelled).toEqual(['t-new']);
    expect(result).toMatchObject({ status: 'ok', taskId: 't-new' });
  });

  it('stamps the session id on a new run and reuses it afterwards', () => {
    const runs = createFakeRuns();
    let stored: ReturnType<typeof runs.create> | undefined;
    // eslint-disable-next-line typescript/unbound-method -- fake service methods are plain arrows
    const originalCreate = runs.create;
    runs.create = (input) => {
      const run = originalCreate(input);
      stored = run;
      return run;
    };
    runs.getBySession = () => stored;
    const scoped = scopeRuns(runs, 'sess-new');

    const first = scoped.create({ objective: 'wall art', platforms: ['etsy'] });
    const second = scoped.create({ objective: 'renamed', platforms: ['etsy'] });

    expect(first.sessionId).toBe('sess-new');
    expect(second).toBe(first);
    expect(second.objective).toBe('wall art');
  });

  it('reuses an existing scoped run and starts its missing task', async () => {
    const runs = createFakeRuns();
    let createCalls = 0;
    // eslint-disable-next-line typescript/unbound-method -- fake service methods are plain arrows
    const originalCreate = runs.create;
    runs.create = (input) => {
      createCalls += 1;
      return originalCreate(input);
    };
    const services = {
      ...createFakeServices(),
      runs: scopeRuns(runs, 'sess-1'),
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'start_research',
      { goal: 'wall art', platforms: ['etsy'], markets: ['US'] },
      { confirmed: true },
    )) as { status: string; researchId: string; taskId: string };

    // getBySession already returns the fake run, so create is never called and
    // the first start still dispatches the task the run was missing.
    expect(createCalls).toBe(0);
    expect(result).toMatchObject({ status: 'ok', researchId: 'r1', taskId: 't1' });
    expect(runs.taskIds).toEqual(['t1']);
  });

  it('reuses the active task instead of dispatching a second collection', async () => {
    const services = createFakeServices();
    services.runs.taskIds.push('t-active');
    const activeTask = { ...testCreatedTask, id: 't-active', status: 'running' as const };
    services.research.get = (taskId) => (taskId === activeTask.id ? activeTask : undefined);
    let createCalls = 0;
    services.research.create = async () => {
      createCalls += 1;
      return { ...testCreatedTask, id: 't-second' };
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'start_research',
      { goal: 'wall art', platforms: ['etsy'], markets: ['US'] },
      { confirmed: true },
    )) as { status: string; researchId: string; taskId: string; warnings: string[] };

    expect(result).toMatchObject({
      status: 'ok',
      researchId: 'r1',
      taskId: 't-active',
      warnings: [],
    });
    expect(createCalls).toBe(0);
    expect(services.runs.taskIds).toEqual(['t-active']);
  });

  it('starts a new collection task when the newest linked task has ended', async () => {
    const services = createFakeServices();
    services.runs.taskIds.push('t-old');
    services.research.get = (taskId) =>
      taskId === 't-old' ? { ...testCreatedTask, id: 't-old', status: 'completed' } : undefined;
    const started: string[] = [];
    services.research.create = async () => ({ ...testCreatedTask, id: 't-new' });
    services.research.start = async (taskId) => {
      started.push(taskId);
      return { ...testCreatedTask, id: taskId, status: 'running' };
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'start_research',
      { goal: 'wall art', platforms: ['etsy'], markets: ['US'] },
      { confirmed: true },
    )) as { status: string; researchId: string; taskId: string; warnings: string[] };

    expect(result).toMatchObject({ status: 'ok', researchId: 'r1', taskId: 't-new' });
    expect(result.warnings.join(' ')).toContain('t-old');
    expect(result.warnings.join(' ')).toContain('started a new collection task');
    expect(started).toEqual(['t-new']);
    expect(services.runs.taskIds).toEqual(['t-old', 't-new']);
  });

  it('refuses to start a task on a finalized run', async () => {
    const services = createFakeServices();
    services.runs.create = (input) => ({
      ...testRun,
      objective: input.objective,
      status: 'finalized' as const,
    });
    let createCalls = 0;
    services.research.create = async () => {
      createCalls += 1;
      return testCreatedTask;
    };
    const registry = createToolRegistry(services);

    const result = (await registry.call(
      'start_research',
      { goal: 'wall art', platforms: ['etsy'] },
      { confirmed: true },
    )) as { status: string; warnings: string[] };

    expect(result.status).toBe('unsupported');
    expect(result.warnings.join(' ')).toContain('finalized');
    expect(result.warnings.join(' ')).toContain('new research session');
    expect(createCalls).toBe(0);
    expect(services.runs.taskIds).toEqual([]);
  });

  it('retargets the run objective before starting a new collection task', async () => {
    const calls: string[] = [];
    const runs = createFakeRuns();
    // eslint-disable-next-line typescript/unbound-method -- fake service methods are plain arrows
    const originalCreate = runs.create;
    runs.create = (input) => {
      calls.push('create-run');
      return originalCreate(input);
    };
    // eslint-disable-next-line typescript/unbound-method -- fake service methods are plain arrows
    const originalUpdateObjective = runs.updateObjective;
    runs.updateObjective = (researchId, objective) => {
      calls.push(`objective:${objective}`);
      return originalUpdateObjective(researchId, objective);
    };
    const services = {
      ...createFakeServices(),
      runs: scopeRuns(runs, 'sess-1'),
    };
    services.research.create = async (input) => {
      calls.push(`task:${input.goal}`);
      return { ...testCreatedTask, id: 't2', input, platforms: input.platforms };
    };
    services.research.start = async (taskId) => {
      calls.push(`start:${taskId}`);
      return { ...testCreatedTask, id: taskId, status: 'running' };
    };
    // eslint-disable-next-line typescript/unbound-method -- fake service methods are plain arrows
    const originalLinkTask = runs.linkTask;
    runs.linkTask = (researchId, taskId) => {
      calls.push(`link:${taskId}`);
      return originalLinkTask(researchId, taskId);
    };
    const registry = createToolRegistry(services);

    // The scoped run's objective is "find wall art opportunities".
    const result = (await registry.call(
      'start_research',
      { goal: 'garden wall art', platforms: ['etsy'] },
      { confirmed: true },
    )) as { status: string; researchId: string; taskId: string };

    expect(result).toMatchObject({ status: 'ok', researchId: 'r1', taskId: 't2' });
    expect(calls).toEqual([
      'objective:garden wall art',
      'task:garden wall art',
      'start:t2',
      'link:t2',
    ]);
    expect(runs.taskIds).toEqual(['t2']);
  });

  it('inventories 42 tools', () => {
    const registry = createToolRegistry(createFakeServices());
    expect(registry.names).toHaveLength(42);
    expect(new Set(registry.names).size).toBe(42);
  });
});
