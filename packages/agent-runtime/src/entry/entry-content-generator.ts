import type { ProductConcept } from '@product-scout/contracts';
import { z } from 'zod';

export interface EntryContentInput {
  productName: string;
  market: string;
  allowedEvidenceIds: readonly string[];
  competitionGaps: readonly string[];
  customerPainPoints: readonly string[];
  customerMotivations: readonly string[];
  pricing: {
    currency: string;
    targetPrice: number;
    minimumPrice?: number | undefined;
    maximumPrice?: number | undefined;
  };
}

export interface EntryContentModelOutput {
  productConcepts?: unknown;
  differentiationStrategies?: unknown;
  listingStrategy?: unknown;
  marketingStrategy?: unknown;
  assumptions?: unknown;
}

export type EntryContentModelCall = (input: {
  system: string;
  prompt: unknown;
  schemaName: string;
}) => Promise<EntryContentModelOutput>;

export interface EntryContentDraft {
  productConcepts: ProductConcept[];
  differentiationStrategies: string[];
  listingStrategy: { descriptionPoints: string[]; imageGuidance: string[] };
  marketingStrategy: { channels: string[]; messaging: string[]; launchPlan: string[] };
  assumptions: string[];
  warnings: string[];
  generatedAt: string;
}

const ModelOutputSchema = z.object({
  productConcepts: z
    .array(
      z.object({
        name: z.string().min(1),
        description: z.string().min(1),
        differentiation: z.string().min(1),
        evidenceIds: z.array(z.string().min(1)).min(1),
      }),
    )
    .default([]),
  differentiationStrategies: z.array(z.string().min(1)).default([]),
  listingStrategy: z
    .object({
      descriptionPoints: z.array(z.string().min(1)).default([]),
      imageGuidance: z.array(z.string().min(1)).default([]),
    })
    .default({ descriptionPoints: [], imageGuidance: [] }),
  marketingStrategy: z
    .object({
      channels: z.array(z.string().min(1)).default([]),
      messaging: z.array(z.string().min(1)).default([]),
      launchPlan: z.array(z.string().min(1)).default([]),
    })
    .default({ channels: [], messaging: [], launchPlan: [] }),
  assumptions: z.array(z.string().min(1)).default([]),
});

const SYSTEM = [
  'You draft market-entry content from verified evidence only.',
  'Every product concept must cite evidence ids from allowedEvidenceIds.',
  'Do not invent suppliers, prices, sales, demographics or guarantees.',
  'Put anything not directly supported into assumptions.',
].join(' ');

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter((value) => value.length > 0))];
}

export class EntryContentGenerator {
  private readonly now: () => string;

  constructor(
    private readonly options: {
      modelCall: EntryContentModelCall;
      now?: () => string;
    },
  ) {
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async generate(input: EntryContentInput): Promise<EntryContentDraft> {
    const allowed = new Set(input.allowedEvidenceIds.map((id) => id.trim()).filter(Boolean));
    const raw = await this.options.modelCall({
      system: SYSTEM,
      prompt: input,
      schemaName: 'EntryContentDraft',
    });
    const parsed = ModelOutputSchema.parse(raw);
    const warnings: string[] = [];

    const productConcepts: ProductConcept[] = [];
    for (const concept of parsed.productConcepts) {
      const invalid = concept.evidenceIds.filter((id) => !allowed.has(id));
      const valid = concept.evidenceIds.filter((id) => allowed.has(id));
      if (invalid.length > 0) {
        // Do not echo the rejected concept name: unsupported concepts must not leak into the draft.
        warnings.push(
          `dropped unsupported evidence ids from product concept: ${invalid.join(', ')}`,
        );
      }
      if (valid.length === 0) continue;
      productConcepts.push({
        name: concept.name,
        description: concept.description,
        differentiation: concept.differentiation,
        evidenceIds: uniqueStrings(valid),
      });
    }

    const assumptions = uniqueStrings(parsed.assumptions);
    const strategies = uniqueStrings(parsed.differentiationStrategies);
    return {
      productConcepts,
      differentiationStrategies: strategies,
      listingStrategy: {
        descriptionPoints: uniqueStrings(parsed.listingStrategy.descriptionPoints),
        imageGuidance: uniqueStrings(parsed.listingStrategy.imageGuidance),
      },
      marketingStrategy: {
        channels: uniqueStrings(parsed.marketingStrategy.channels),
        messaging: uniqueStrings(parsed.marketingStrategy.messaging),
        launchPlan: uniqueStrings(parsed.marketingStrategy.launchPlan),
      },
      assumptions,
      warnings,
      generatedAt: this.now(),
    };
  }
}
