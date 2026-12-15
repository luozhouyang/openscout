import { describe, expect, it } from 'vitest';

import { EntryContentGenerator } from './entry-content-generator.ts';

const input = {
  productName: 'Linen tote',
  market: 'US',
  allowedEvidenceIds: ['ev-comp', 'ev-review'],
  competitionGaps: ['Offer a laptop sleeve variant'],
  customerPainPoints: ['straps too thin'],
  customerMotivations: ['machine washable'],
  pricing: { currency: 'USD', targetPrice: 25, minimumPrice: 18, maximumPrice: 32 },
};

describe('EntryContentGenerator', () => {
  it('keeps only evidence-backed concepts and strategies and lists assumptions', async () => {
    const generator = new EntryContentGenerator({
      modelCall: async () => ({
        productConcepts: [
          {
            name: 'Linen commuter tote',
            description: 'Padded laptop sleeve',
            differentiation: 'Reinforced straps',
            evidenceIds: ['ev-comp'],
          },
          {
            name: 'Invented concept',
            description: 'No evidence',
            differentiation: 'Fake',
            evidenceIds: ['ev-made-up'],
          },
        ],
        differentiationStrategies: ['Reinforced straps'],
        listingStrategy: {
          descriptionPoints: ['machine washable'],
          imageGuidance: ['Show laptop fitting'],
        },
        marketingStrategy: {
          channels: ['Etsy search ads'],
          messaging: ['Carry it all'],
          launchPlan: ['Launch with 3 colorways'],
        },
        assumptions: ['Colorways are a proposal'],
      }),
      now: () => '2026-12-15T00:00:00.000Z',
    });

    const draft = await generator.generate(input);
    expect(draft.productConcepts).toHaveLength(1);
    expect(draft.productConcepts[0]?.name).toBe('Linen commuter tote');
    expect(draft.differentiationStrategies).toEqual(['Reinforced straps']);
    expect(draft.marketingStrategy.channels).toEqual(['Etsy search ads']);
    expect(draft.assumptions).toContain('Colorways are a proposal');
    expect(draft.warnings.join(' ')).toContain('ev-made-up');
    expect(JSON.stringify(draft)).not.toContain('Invented concept');
  });
});
