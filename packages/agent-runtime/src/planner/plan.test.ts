import { describe, expect, it } from 'vitest';

import { normalizePlan, topologicalOrder } from './plan.ts';

describe('normalizePlan inputFrom', () => {
  it('preserves valid inputFrom mappings on normalized steps', () => {
    const plan = normalizePlan({
      steps: [
        { id: 's1', name: 'discover', tool: 'discover', input: {} },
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

    expect(plan.steps[1]?.inputFrom).toEqual({ opportunityId: 's1.opportunityIds.0' });
    expect(plan.steps[0]?.inputFrom).toBeUndefined();
  });

  it('rejects inputFrom referencing a step that is not in dependsOn', () => {
    expect(() =>
      normalizePlan({
        steps: [
          { id: 's1', name: 'a', tool: 'a' },
          { id: 's2', name: 'b', tool: 'b', inputFrom: { x: 's1.value' } },
        ],
      }),
    ).toThrow(/plan step s2 inputFrom/);
  });

  it('rejects inputFrom without a nested output path', () => {
    expect(() =>
      normalizePlan({
        steps: [
          { id: 's1', name: 'a', tool: 'a' },
          { id: 's2', name: 'b', tool: 'b', dependsOn: ['s1'], inputFrom: { x: 's1' } },
        ],
      }),
    ).toThrow(/plan step s2 inputFrom/);
  });
});

describe('topologicalOrder', () => {
  it('keeps plan order for independent steps deterministically', () => {
    const plan = normalizePlan({
      steps: [
        { id: 'a', name: 'a', tool: 'a', input: {} },
        { id: 'b', name: 'b', tool: 'b', input: {}, dependsOn: ['a'] },
        { id: 'c', name: 'c', tool: 'c', input: {} },
        { id: 'd', name: 'd', tool: 'd', input: {}, dependsOn: ['b'] },
      ],
    });
    expect(topologicalOrder(plan.steps).map((step) => step.id)).toEqual(['a', 'c', 'b', 'd']);
  });
});
