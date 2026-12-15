import { describe, expect, it, vi } from 'vitest';

import { normalizePlan } from '../planner/plan.ts';
import { resolveStepInput, runPlanSteps } from './plan-runner.ts';

describe('resolveStepInput', () => {
  it('resolves dependency output paths into top-level inputs', () => {
    const plan = normalizePlan({
      steps: [
        { id: 's1', name: 'discover', tool: 'discover_emerging_niches', input: { query: 'mug' } },
        {
          id: 's2',
          name: 'plan',
          tool: 'generate_market_entry_plan',
          input: { productId: 'p1' },
          dependsOn: ['s1'],
          inputFrom: { opportunityId: 's1.opportunityIds.0' },
        },
      ],
    });
    const s2 = plan.steps[1]!;
    expect(resolveStepInput(s2, { s1: { opportunityIds: ['op-1'] } })).toEqual({
      productId: 'p1',
      opportunityId: 'op-1',
    });
  });

  it('rejects paths referencing non-dependency steps', () => {
    expect(() =>
      normalizePlan({
        steps: [
          { id: 's1', name: 'a', tool: 'a' },
          { id: 's2', name: 'b', tool: 'b', dependsOn: ['s1'], inputFrom: { x: 's1.value' } },
          { id: 's3', name: 'c', tool: 'c', dependsOn: ['s2'], inputFrom: { y: 's1.value' } },
        ],
      }),
    ).toThrow(/inputFrom/);
  });
});

describe('runPlanSteps', () => {
  it('executes steps in dependency order and injects earlier outputs', async () => {
    const plan = normalizePlan({
      steps: [
        { id: 's1', name: 'discover', tool: 'discover', input: { query: 'mug' } },
        {
          id: 's2',
          name: 'entry',
          tool: 'entry',
          input: { market: 'US' },
          dependsOn: ['s1'],
          inputFrom: { opportunityId: 's1.opportunityIds.0' },
        },
      ],
    });
    const call = vi.fn(async (tool: string, input: unknown) =>
      tool === 'discover' ? { opportunityIds: ['op-1'] } : { ok: true, received: input },
    );
    const results = await runPlanSteps(plan, { call });

    expect(results.map((r) => r.stepId)).toEqual(['s1', 's2']);
    expect(call).toHaveBeenNthCalledWith(
      2,
      'entry',
      { market: 'US', opportunityId: 'op-1' },
      expect.any(Object),
    );
    expect(results[1]?.output).toEqual({
      ok: true,
      received: { market: 'US', opportunityId: 'op-1' },
    });
  });

  it('fails with a clear error when a dependency output path is missing', async () => {
    const plan = normalizePlan({
      steps: [
        { id: 's1', name: 'discover', tool: 'discover', input: {} },
        {
          id: 's2',
          name: 'entry',
          tool: 'entry',
          input: {},
          dependsOn: ['s1'],
          inputFrom: { opportunityId: 's1.missing.path' },
        },
      ],
    });
    await expect(runPlanSteps(plan, { call: async () => ({}) })).rejects.toThrow(/inputFrom/);
  });
});
