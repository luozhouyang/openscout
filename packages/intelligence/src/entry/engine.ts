import {
  MarketEntryStrategySchema,
  type ActionItem,
  type MarketEntryStrategy,
  type ProductConcept,
  type RiskAssessment,
  type SourcingRecommendation,
} from '@openscout/contracts';

/**
 * Market entry strategy assembly (architecture §11.6).
 *
 * M3 is deliberately deterministic: the engine projects *verified* inputs into
 * the contract shape and never fills a gap with generated prose. In particular,
 * sourcing recommendations are only kept when a supplier id and at least one
 * evidence id are present, so an empty supplier catalogue produces an empty
 * list instead of an invented supplier, quote or capacity figure. AI-authored
 * strategy text belongs to M4 and arrives as already-evidenced input.
 */

const RISK_SEVERITIES = new Set(['low', 'medium', 'high']);
const ACTION_STATUSES = new Set(['pending', 'in_progress', 'done']);

export interface EntryStrategyPricingInput {
  currency?: string | undefined;
  targetPrice: number;
  minimumPrice?: number | undefined;
  maximumPrice?: number | undefined;
  rationale?: string | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface EntryStrategyListingInput {
  /** Kept for compatibility with the report-facing shape; mapped to titleTemplate. */
  title?: string | undefined;
  titleTemplate?: string | undefined;
  keywords?: readonly string[] | undefined;
  descriptionPoints?: readonly string[] | undefined;
  imageGuidance?: readonly string[] | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface EntryStrategyMarketingInput {
  channels?: readonly string[] | undefined;
  messaging?: readonly string[] | undefined;
  launchPlan?: readonly string[] | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface EntryStrategySourcingInput {
  supplierId: string;
  quoteId?: string | undefined;
  rationale: string;
  score?: number | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface EntryStrategyRiskInput {
  category: string;
  description: string;
  severity: RiskAssessment['severity'];
  mitigation?: string | undefined;
  evidenceIds?: readonly string[] | undefined;
}

export interface EntryStrategyActionInput {
  id: string;
  title: string;
  description?: string | undefined;
  owner?: string | undefined;
  dueDate?: string | undefined;
  /** Required: a missing status must not be silently reported as `pending`. */
  status: ActionItem['status'];
}

export interface EntryStrategyProductConceptInput {
  name: string;
  description: string;
  differentiation: string;
  evidenceIds?: readonly string[] | undefined;
}

export interface EntryStrategyInput {
  opportunityId: string;
  /** Markets explicitly validated upstream; whitespace is trimmed, order kept. */
  targetMarkets?: readonly string[] | undefined;
  productConcepts?: readonly EntryStrategyProductConceptInput[] | undefined;
  differentiationStrategies?: readonly string[] | undefined;
  sourcingRecommendations?: readonly EntryStrategySourcingInput[] | undefined;
  pricingStrategy: EntryStrategyPricingInput;
  listingStrategy: EntryStrategyListingInput;
  marketingStrategy: EntryStrategyMarketingInput;
  /** Risks already identified upstream; deterministic defaults are added below. */
  risks?: readonly EntryStrategyRiskInput[] | undefined;
  actionPlan?: readonly EntryStrategyActionInput[] | undefined;
  evidenceIds?: readonly string[] | undefined;
  /** Explicit gaps make the default `data_gap` risk concrete. */
  dataGaps?: readonly string[] | undefined;
}

function uniqueNonBlank(values: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values ?? []) {
    const trimmed = value.trim();
    if (trimmed.length === 0 || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function uniqueNonBlankPreservingCase(values: readonly string[] | undefined): string[] {
  // Markets are compared case-insensitively because `US` and `us` denote the
  // same market, but the first spelling is preserved for display.
  const seen = new Set<string>();
  const result: string[] = [];

  for (const value of values ?? []) {
    const trimmed = value.trim();
    const key = trimmed.toLowerCase();
    if (trimmed.length === 0 || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

function finiteNumber(value: number | undefined): number | undefined {
  return value !== undefined && Number.isFinite(value) ? value : undefined;
}

function nonNegativeNumber(value: number | undefined): number | undefined {
  const finite = finiteNumber(value);
  return finite !== undefined && finite >= 0 ? finite : undefined;
}

function normalizeCurrency(value: string | undefined): { currency: string; missing: boolean } {
  const trimmed = value?.trim().toUpperCase() ?? '';
  return /^[A-Z]{3}$/.test(trimmed)
    ? { currency: trimmed, missing: false }
    : { currency: 'XXX', missing: true };
}

function normalizeEvidenceIds(values: readonly string[] | undefined): string[] {
  return uniqueNonBlank(values);
}

function normalizeProductConcept(
  concept: EntryStrategyProductConceptInput,
): ProductConcept | undefined {
  const name = concept.name.trim();
  const description = concept.description.trim();
  const differentiation = concept.differentiation.trim();
  const evidenceIds = normalizeEvidenceIds(concept.evidenceIds);
  if (
    name.length === 0 ||
    description.length === 0 ||
    differentiation.length === 0 ||
    evidenceIds.length === 0
  ) {
    return undefined;
  }

  return { name, description, differentiation, evidenceIds };
}

function normalizeSourcingRecommendation(
  recommendation: EntryStrategySourcingInput,
): SourcingRecommendation | undefined {
  const supplierId = recommendation.supplierId.trim();
  const rationale = recommendation.rationale.trim();
  const evidenceIds = normalizeEvidenceIds(recommendation.evidenceIds);

  // No supplier id, rationale or evidence means there is nothing traceable to
  // recommend. Dropping the row is safer than emitting a plausible-looking one.
  if (supplierId.length === 0 || rationale.length === 0 || evidenceIds.length === 0) {
    return undefined;
  }

  const quoteId = recommendation.quoteId?.trim();
  const score = finiteNumber(recommendation.score);
  return {
    supplierId,
    ...(quoteId === undefined || quoteId.length === 0 ? {} : { quoteId }),
    rationale,
    ...(score === undefined || score < 0 || score > 100 ? {} : { score }),
    evidenceIds,
  };
}

function normalizeRisk(risk: EntryStrategyRiskInput): RiskAssessment | undefined {
  const category = risk.category.trim();
  const description = risk.description.trim();
  if (!RISK_SEVERITIES.has(risk.severity)) {
    throw new TypeError(`risk severity must be low, medium or high: ${String(risk.severity)}`);
  }
  if (category.length === 0 || description.length === 0) {
    return undefined;
  }

  const mitigation = risk.mitigation?.trim();
  return {
    category,
    description,
    severity: risk.severity,
    ...(mitigation === undefined || mitigation.length === 0 ? {} : { mitigation }),
    evidenceIds: normalizeEvidenceIds(risk.evidenceIds),
  };
}

function normalizeActionItem(item: EntryStrategyActionInput): ActionItem | undefined {
  const id = item.id.trim();
  const title = item.title.trim();
  if (id.length === 0 || title.length === 0) {
    return undefined;
  }
  if (item.status === undefined || !ACTION_STATUSES.has(item.status)) {
    throw new TypeError(
      `actionPlan status must be pending, in_progress or done: ${String(item.status)}`,
    );
  }

  const description = item.description?.trim();
  const owner = item.owner?.trim();
  const dueDate = item.dueDate?.trim();
  return {
    id,
    title,
    ...(description === undefined || description.length === 0 ? {} : { description }),
    ...(owner === undefined || owner.length === 0 ? {} : { owner }),
    ...(dueDate === undefined || dueDate.length === 0 ? {} : { dueDate }),
    status: item.status,
  };
}

function defaultRisks(
  gaps: readonly string[],
  existing: readonly RiskAssessment[],
): RiskAssessment[] {
  const existingCategories = new Set(existing.map((risk) => risk.category.toLowerCase()));
  const risks = [...existing];
  const surfacedGaps = uniqueNonBlank(gaps);

  if (surfacedGaps.length > 0) {
    risks.push({
      category: 'data_gap',
      description: `数据缺口：${surfacedGaps.join('；')}`,
      severity: 'medium',
      evidenceIds: [],
    });
  } else if (!existingCategories.has('data_gap')) {
    risks.push({
      category: 'data_gap',
      description: '数据缺口：部分市场、利润或供应商数据尚未验证，进入前需要补齐并标注证据。',
      severity: 'medium',
      evidenceIds: [],
    });
  }

  if (!existingCategories.has('competition')) {
    risks.push({
      category: 'competition',
      description: '竞争风险：现有卖家的价格、评价和广告投入可能压缩进入后的利润空间。',
      severity: 'medium',
      evidenceIds: [],
    });
  }

  return risks;
}

function collectEvidenceIds(
  input: EntryStrategyInput,
  strategy: {
    pricingStrategy: MarketEntryStrategy['pricingStrategy'];
    listingStrategy: MarketEntryStrategy['listingStrategy'];
    marketingStrategy: MarketEntryStrategy['marketingStrategy'];
    sourcingRecommendations: readonly SourcingRecommendation[];
    productConcepts: readonly ProductConcept[];
    risks: readonly RiskAssessment[];
  },
): string[] {
  const collected = new Set<string>();
  const add = (ids: readonly string[] | undefined): void => {
    for (const id of ids ?? []) {
      const trimmed = id.trim();
      if (trimmed.length > 0) {
        collected.add(trimmed);
      }
    }
  };

  add(input.evidenceIds);
  add(strategy.pricingStrategy.evidenceIds);
  add(strategy.listingStrategy.evidenceIds);
  add(strategy.marketingStrategy.evidenceIds);
  for (const concept of strategy.productConcepts) {
    add(concept.evidenceIds);
  }
  for (const recommendation of strategy.sourcingRecommendations) {
    add(recommendation.evidenceIds);
  }
  for (const risk of strategy.risks) {
    add(risk.evidenceIds);
  }

  return [...collected];
}

/**
 * Assembles a market entry strategy from verified upstream analysis.
 *
 * The function is pure and deterministic. It never creates supplier names,
 * prices, capacities, product concepts or differentiation directions that were
 * not supplied, and every kept recommendation carries the evidence ids that
 * justified it.
 */
export function generateMarketEntryStrategy(input: EntryStrategyInput): MarketEntryStrategy {
  const opportunityId = input.opportunityId.trim();
  if (opportunityId.length === 0) {
    throw new TypeError('opportunityId must be a non-empty string');
  }
  if (
    !Number.isFinite(input.pricingStrategy.targetPrice) ||
    input.pricingStrategy.targetPrice < 0
  ) {
    throw new TypeError('pricingStrategy.targetPrice must be a non-negative finite number');
  }

  const targetMarkets = uniqueNonBlankPreservingCase(input.targetMarkets);
  const gaps: string[] = [...uniqueNonBlank(input.dataGaps)];

  const pricingEvidenceIds = normalizeEvidenceIds(input.pricingStrategy.evidenceIds);
  if (pricingEvidenceIds.length === 0) {
    throw new TypeError(
      'pricingStrategy.evidenceIds must contain at least one evidence id for a priced recommendation',
    );
  }
  const currency = normalizeCurrency(input.pricingStrategy.currency);
  if (currency.missing) {
    gaps.push('币种缺失或无效，已以 XXX（无货币）表示。');
  }

  const productConcepts: ProductConcept[] = [];
  let droppedProductConcept = false;
  for (const rawConcept of input.productConcepts ?? []) {
    const concept = normalizeProductConcept(rawConcept);
    if (concept !== undefined) {
      productConcepts.push(concept);
      continue;
    }
    const hasContent = [rawConcept.name, rawConcept.description, rawConcept.differentiation].some(
      (value) => value.trim().length > 0,
    );
    if (hasContent && normalizeEvidenceIds(rawConcept.evidenceIds).length === 0) {
      droppedProductConcept = true;
    }
  }
  if (droppedProductConcept) {
    gaps.push('部分商品概念缺少证据，已从策略中移除。');
  }

  const differentiationStrategies = uniqueNonBlank(input.differentiationStrategies);
  const sourcingRecommendations = (input.sourcingRecommendations ?? [])
    .map(normalizeSourcingRecommendation)
    .filter(
      (recommendation): recommendation is SourcingRecommendation => recommendation !== undefined,
    );

  const minimumPrice = nonNegativeNumber(input.pricingStrategy.minimumPrice);
  const maximumPrice = nonNegativeNumber(input.pricingStrategy.maximumPrice);
  const pricingRationale = input.pricingStrategy.rationale?.trim();
  const pricingStrategy: MarketEntryStrategy['pricingStrategy'] = {
    currency: currency.currency,
    targetPrice: input.pricingStrategy.targetPrice,
    ...(minimumPrice === undefined ? {} : { minimumPrice }),
    ...(maximumPrice === undefined ? {} : { maximumPrice }),
    ...(pricingRationale === undefined || pricingRationale.length === 0
      ? {}
      : { rationale: pricingRationale }),
    evidenceIds: pricingEvidenceIds,
  };

  const titleTemplate = (
    input.listingStrategy.titleTemplate ??
    input.listingStrategy.title ??
    ''
  ).trim();
  const listingEvidenceIds = normalizeEvidenceIds(input.listingStrategy.evidenceIds);
  const keywords = uniqueNonBlank(input.listingStrategy.keywords);
  const descriptionPoints = uniqueNonBlank(input.listingStrategy.descriptionPoints);
  const imageGuidance = uniqueNonBlank(input.listingStrategy.imageGuidance);
  const hasListingContent =
    titleTemplate.length > 0 ||
    keywords.length > 0 ||
    descriptionPoints.length > 0 ||
    imageGuidance.length > 0;
  let listingStrategy: MarketEntryStrategy['listingStrategy'];
  if (hasListingContent && listingEvidenceIds.length === 0) {
    gaps.push('商品列表建议缺少证据，已从策略中省略。');
    listingStrategy = {
      keywords: [],
      descriptionPoints: [],
      imageGuidance: [],
      evidenceIds: [],
    };
  } else {
    listingStrategy = {
      ...(titleTemplate.length === 0 ? {} : { titleTemplate }),
      keywords,
      descriptionPoints,
      imageGuidance,
      evidenceIds: listingEvidenceIds,
    };
  }

  const marketingEvidenceIds = normalizeEvidenceIds(input.marketingStrategy.evidenceIds);
  const channels = uniqueNonBlank(input.marketingStrategy.channels);
  const messaging = uniqueNonBlank(input.marketingStrategy.messaging);
  const launchPlan = uniqueNonBlank(input.marketingStrategy.launchPlan);
  const hasMarketingContent = channels.length > 0 || messaging.length > 0 || launchPlan.length > 0;
  let marketingStrategy: MarketEntryStrategy['marketingStrategy'];
  if (hasMarketingContent && marketingEvidenceIds.length === 0) {
    gaps.push('营销建议缺少证据，已从策略中省略。');
    marketingStrategy = { channels: [], messaging: [], launchPlan: [], evidenceIds: [] };
  } else {
    marketingStrategy = {
      channels,
      messaging,
      launchPlan,
      evidenceIds: marketingEvidenceIds,
    };
  }

  const suppliedRisks = (input.risks ?? [])
    .map(normalizeRisk)
    .filter((risk): risk is RiskAssessment => risk !== undefined);
  const risks = defaultRisks(gaps, suppliedRisks);

  const actionPlan = (input.actionPlan ?? [])
    .map(normalizeActionItem)
    .filter((item): item is ActionItem => item !== undefined);

  const evidenceIds = collectEvidenceIds(input, {
    pricingStrategy,
    listingStrategy,
    marketingStrategy,
    sourcingRecommendations,
    productConcepts,
    risks,
  });

  const strategy: MarketEntryStrategy = {
    opportunityId,
    targetMarkets,
    productConcepts,
    differentiationStrategies,
    sourcingRecommendations,
    pricingStrategy,
    listingStrategy,
    marketingStrategy,
    risks,
    actionPlan,
    ...(evidenceIds.length === 0 ? {} : { evidenceIds }),
  };

  // Validate before leaving the package so a malformed upstream input can never
  // become a report with an unverifiable recommendation.
  return MarketEntryStrategySchema.parse(strategy);
}

/** Alias used by the implementation brief and earlier call sites. */
export const buildMarketEntryStrategy = generateMarketEntryStrategy;
