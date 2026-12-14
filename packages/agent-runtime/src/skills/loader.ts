/**
 * Skill loading for the research agent (spec §13.4).
 *
 * A skill is a `SKILL.md` file with a small YAML frontmatter block:
 *
 * ```md
 * ---
 * name: product-discovery
 * description: Discover product opportunities.
 * version: 1
 * tools:
 *   - search_marketplace_products
 * ---
 * # Product Discovery
 * ```
 *
 * The parser is intentionally tiny: it supports scalar values, quoted values,
 * inline arrays and one-item-per-line lists. It never executes YAML tags or
 * resolves anchors, so a skill file cannot make the loader read files, expand
 * environment variables, or construct objects. Malformed files are rejected;
 * the loader then keeps the embedded built-ins so a missing or broken skill can
 * never block a research run.
 */

import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Tool names registered by the MCP server (spec §13.3). */
export const DEFAULT_KNOWN_TOOLS: readonly string[] = [
  // Marketplace
  'search_marketplace_products',
  'get_listing_detail',
  'get_seller_detail',
  'get_listing_reviews',
  'get_listing_observations',
  // Trend
  'search_trend_keywords',
  'get_keyword_trends',
  'analyze_seasonality',
  'discover_emerging_niches',
  // Market intelligence
  'estimate_market_demand',
  'analyze_market_growth',
  'analyze_competition',
  'analyze_seller_concentration',
  'discover_product_gaps',
  // Profit
  'calculate_unit_economics',
  'calculate_platform_fees',
  'simulate_pricing',
  'compare_market_profitability',
  // Entry
  'search_suppliers',
  'compare_supplier_quotes',
  'generate_product_concepts',
  'recommend_differentiation',
  'generate_market_entry_plan',
  // Research
  'create_research_task',
  'get_research_task',
  'get_research_results',
  'generate_research_report',
  // Research run
  'start_research',
  'cancel_research',
  'get_research_context',
  'check_research',
  'note_finding',
  'finalize_research',
  // Product workspace
  'list_products',
  'get_product',
  'get_product_analysis',
  'merge_products',
  'promote_opportunity_to_product',
];

/** A parsed skill, aligned with the IPC `SkillSchema`. */
export interface Skill {
  name: string;
  description: string;
  version: string;
  tools: string[];
  content: string;
  /** Non-fatal problems, such as unknown tool names. */
  warnings: string[];
}

export interface ParseSkillOptions {
  /** Tools the runtime may execute. Defaults to the MCP registry tools. */
  knownTools?: readonly string[];
}

export interface SkillLoaderOptions extends ParseSkillOptions {
  /**
   * Skills used when a directory is missing, unreadable or contains a broken
   * file. Defaults to `BUILTIN_SKILLS`; pass `[]` to load only from disk.
   */
  fallbackSkills?: readonly Skill[];
}

/** Canonical order: the six core skills first, then platform skills. */
const SKILL_ORDER: readonly string[] = [
  'product-discovery',
  'customer-market-analysis',
  'market-validation',
  'competition-analysis',
  'product-profitability',
  'market-entry-strategy',
  'etsy-marketplace-research',
  'temu-marketplace-research',
];

const FRONTMATTER_FENCE = '---';
const MAX_SKILL_BYTES = 128 * 1024;

/**
 * Parses a `SKILL.md` document.
 *
 * @throws Error when the frontmatter is missing, malformed, or lacks one of the
 * required fields (`name`, `description`).
 *
 * `version` and `tools` are optional: the Agent Skills spec requires only
 * `name` and `description`. An absent `version` defaults to `'1'`; tools come
 * from `tools`, then from the spec's space-separated `allowed-tools`, else `[]`.
 */
export function parseSkill(source: string, options: ParseSkillOptions = {}): Skill {
  if (typeof source !== 'string') {
    throw new Error('skill source must be a string');
  }
  if (source.length > MAX_SKILL_BYTES) {
    throw new Error(`skill source exceeds ${MAX_SKILL_BYTES} characters`);
  }

  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines[0]?.trim() !== FRONTMATTER_FENCE) {
    throw new Error('skill is missing a leading frontmatter block');
  }

  const end = lines.findIndex((line, index) => index > 0 && line.trim() === FRONTMATTER_FENCE);
  if (end === -1) {
    throw new Error('skill frontmatter is not closed with ---');
  }

  const fields = parseFrontmatter(lines.slice(1, end));
  const content = lines
    .slice(end + 1)
    .join('\n')
    .replace(/^\n+/, '')
    .trimEnd();

  const name = requireString(fields, 'name', 'skill name');
  const description = requireString(fields, 'description', 'skill description');
  const version = optionalString(fields, 'version') ?? '1';
  const tools =
    optionalStringList(fields, 'tools') ?? optionalStringList(fields, 'allowed-tools') ?? [];

  const knownTools = new Set(options.knownTools ?? DEFAULT_KNOWN_TOOLS);
  const warnings = tools
    .filter((tool) => !knownTools.has(tool))
    .map(
      (tool) =>
        `skill "${name}" references unknown tool "${tool}"; the tool is kept for display but will not be executed`,
    );

  if (/^##\s+Workflow\b/m.test(content)) {
    warnings.push(
      'skill uses a legacy "## Workflow" SOP; use "## Default plan" + "## Decision policies" + "## Stop conditions"',
    );
  }

  return { name, description, version, tools, content, warnings };
}

type FrontmatterValue = string | string[] | null;

function parseFrontmatter(lines: readonly string[]): Map<string, FrontmatterValue> {
  const fields = new Map<string, FrontmatterValue>();
  let currentKey: string | undefined;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const lineNumber = index + 2; // 1-based, counting the opening fence
    if (line.trim() === '' || line.trimStart().startsWith('#')) {
      continue;
    }

    const item = /^\s*-\s*(.*)$/.exec(line);
    if (item !== null) {
      if (currentKey === undefined) {
        throw new Error(`skill frontmatter line ${lineNumber}: list item without a key`);
      }
      const value = parseScalar(item[1] ?? '', lineNumber);
      const existing = fields.get(currentKey);
      if (existing === undefined || existing === null) {
        fields.set(currentKey, [value]);
      } else if (Array.isArray(existing)) {
        existing.push(value);
      } else {
        throw new Error(
          `skill frontmatter line ${lineNumber}: "${currentKey}" mixes scalar and list values`,
        );
      }
      continue;
    }

    const entry = /^([A-Za-z0-9_-]+):(.*)$/.exec(line);
    if (entry === null) {
      throw new Error(`skill frontmatter line ${lineNumber} is not a "key: value" entry`);
    }

    const key = entry[1] ?? '';
    if (fields.has(key)) {
      throw new Error(`skill frontmatter repeats the "${key}" field`);
    }
    const rawValue = (entry[2] ?? '').trim();
    currentKey = key;

    if (rawValue === '') {
      fields.set(key, null);
      continue;
    }
    if (rawValue.startsWith('[')) {
      fields.set(key, parseInlineArray(rawValue, lineNumber));
      continue;
    }
    fields.set(key, parseScalar(rawValue, lineNumber));
  }

  return fields;
}

function parseInlineArray(raw: string, lineNumber: number): string[] {
  if (!raw.endsWith(']')) {
    throw new Error(`skill frontmatter line ${lineNumber}: unterminated inline list`);
  }
  const inner = raw.slice(1, -1).trim();
  if (inner === '') {
    return [];
  }
  return inner.split(',').map((part) => parseScalar(part.trim(), lineNumber));
}

function parseScalar(raw: string, lineNumber: number): string {
  const value = raw.trim();
  if (value === '') {
    return '';
  }
  const first = value[0];
  if (first === '"' || first === "'") {
    if (!value.endsWith(first) || value.length < 2) {
      throw new Error(`skill frontmatter line ${lineNumber}: unterminated quoted value`);
    }
    return value.slice(1, -1).replace(/\\(["'\\])/g, '$1');
  }
  if (value.startsWith('[') || value.endsWith(']')) {
    throw new Error(`skill frontmatter line ${lineNumber}: malformed inline list`);
  }
  if (/^[&*!|>{]/.test(value)) {
    throw new Error(`skill frontmatter line ${lineNumber}: unsupported YAML construct`);
  }
  return value;
}

function requireString(
  fields: ReadonlyMap<string, FrontmatterValue>,
  key: string,
  label: string,
): string {
  const value = fields.get(key);
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`skill ${label} "${key}" must be a non-empty string`);
  }
  return value.trim();
}

/** A trimmed scalar, or `undefined` when the field is absent or empty. */
function optionalString(
  fields: ReadonlyMap<string, FrontmatterValue>,
  key: string,
): string | undefined {
  const value = fields.get(key);
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

/**
 * A list of names, or `undefined` when the field is absent or empty.
 *
 * A scalar is split on whitespace, which is the Agent Skills `allowed-tools`
 * form; an array contributes its trimmed, non-empty entries.
 */
function optionalStringList(
  fields: ReadonlyMap<string, FrontmatterValue>,
  key: string,
): string[] | undefined {
  const value = fields.get(key);
  if (Array.isArray(value)) {
    const entries = value.map((entry) => entry.trim()).filter((entry) => entry !== '');
    return entries.length === 0 ? undefined : entries;
  }
  if (typeof value === 'string') {
    const entries = value.split(/\s+/).filter((entry) => entry !== '');
    return entries.length === 0 ? undefined : entries;
  }
  return undefined;
}

/**
 * Loads every `SKILL.md` below a directory.
 *
 * The method never throws: a missing directory, an unreadable file or an
 * invalid skill simply falls back to the embedded built-ins. Loaded skills
 * override a built-in with the same name (the documented user-override flow).
 */
export class SkillLoader {
  readonly knownTools: readonly string[];
  private readonly fallbackSkills: readonly Skill[];

  constructor(options: SkillLoaderOptions = {}) {
    this.knownTools = options.knownTools ?? DEFAULT_KNOWN_TOOLS;
    this.fallbackSkills = options.fallbackSkills ?? BUILTIN_SKILLS;
  }

  async loadDirectory(directory: string): Promise<Skill[]> {
    const loaded = new Map<string, Skill>();

    try {
      await collectSkills(directory, this.knownTools, loaded, 0);
    } catch {
      return cloneSkills(this.fallbackSkills);
    }

    if (loaded.size === 0) {
      return cloneSkills(this.fallbackSkills);
    }

    const merged = new Map<string, Skill>();
    for (const fallback of this.fallbackSkills) {
      merged.set(fallback.name, cloneSkill(fallback));
    }
    for (const [name, skill] of loaded) {
      merged.set(name, skill);
    }

    return sortSkills([...merged.values()]);
  }
}

async function collectSkills(
  directory: string,
  knownTools: readonly string[],
  loaded: Map<string, Skill>,
  depth: number,
): Promise<void> {
  if (depth > 8) {
    return;
  }

  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await collectSkills(path, knownTools, loaded, depth + 1);
      continue;
    }
    if (!entry.isFile() || entry.name !== 'SKILL.md') {
      continue;
    }

    try {
      const source = await readFile(path, 'utf8');
      const skill = parseSkill(source, { knownTools });
      loaded.set(skill.name, skill);
    } catch {
      // A broken file must not hide the built-in skill of the same name.
    }
  }
}

function sortSkills(skills: readonly Skill[]): Skill[] {
  return [...skills].sort((left, right) => {
    const leftIndex = SKILL_ORDER.indexOf(left.name);
    const rightIndex = SKILL_ORDER.indexOf(right.name);
    if (leftIndex !== rightIndex) {
      return (
        (leftIndex === -1 ? Number.MAX_SAFE_INTEGER : leftIndex) -
        (rightIndex === -1 ? Number.MAX_SAFE_INTEGER : rightIndex)
      );
    }
    return left.name.localeCompare(right.name);
  });
}

function cloneSkill(skill: Skill): Skill {
  return {
    ...skill,
    tools: [...skill.tools],
    warnings: [...skill.warnings],
  };
}

function cloneSkills(skills: readonly Skill[]): Skill[] {
  return skills.map(cloneSkill);
}

/** How every skill reads the run context before it acts or publishes. */
const RUN_STATE_BASICS: readonly string[] = [
  'Call `get_research_context` first: read coverage, unknowns, gaps, artifacts and budget before choosing the next action.',
  "Read each gap's `message` and `blocks`, then pick a registered tool yourself instead of improvising the missing metric.",
  'Call `check_research` before `finalize_research`; an error finding blocks publish until the artifact is refreshed.',
];

interface BuiltinSections {
  /** The common path; say where to deviate and where to stop early. */
  plan: readonly string[];
  /** What may be concluded, what must stay unknown, what cannot substitute for what. */
  policies: readonly string[];
  /** When evidence collection is no longer worth it, and how to publish inconclusive. */
  stops: readonly string[];
  /** Skill-specific reading of coverage, gaps, unknowns, critic and refusals. */
  runState: readonly string[];
}

function builtin(
  name: string,
  description: string,
  tools: readonly string[],
  goal: string,
  sections: BuiltinSections,
  evidence: readonly string[],
  missing: readonly string[],
  output: string,
): Skill {
  const content = [
    `# ${name}`,
    '',
    '## Goal',
    '',
    goal,
    '',
    '## Inputs',
    '',
    '- The research goal, target market and time range supplied by the user.',
    '- Evidence returned by the tools listed in the frontmatter.',
    '',
    '## Default plan',
    '',
    ...sections.plan.map((step, index) => `${index + 1}. ${step}`),
    '',
    '## Decision policies',
    '',
    ...sections.policies.map((policy) => `- ${policy}`),
    '',
    '## Stop conditions',
    '',
    ...sections.stops.map((stop) => `- ${stop}`),
    '',
    '## Reading run state',
    '',
    ...sections.runState.map((rule) => `- ${rule}`),
    ...RUN_STATE_BASICS.map((rule) => `- ${rule}`),
    '',
    '## Evidence Rules',
    '',
    ...evidence.map((rule) => `- ${rule}`),
    '',
    '## Missing Data',
    '',
    ...missing.map((rule) => `- ${rule}`),
    '',
    '## Output',
    '',
    output,
  ].join('\n');

  return { name, description, version: '1', tools: [...tools], content, warnings: [] };
}

/**
 * Embedded fallbacks used when `skills/` is missing or partially broken.
 * They intentionally stay short; the full instructions live in `skills/`.
 */
export const BUILTIN_SKILLS: readonly Skill[] = [
  builtin(
    'product-discovery',
    'Discover product opportunities and emerging niches from marketplace and trend evidence.',
    [
      'search_marketplace_products',
      'get_keyword_trends',
      'discover_emerging_niches',
      'get_listing_observations',
    ],
    'Identify niches worth deeper research from marketplace, trend and review evidence.',
    {
      plan: [
        'Normalize keywords and titles, merging synonyms.',
        'Collect candidate listings and trend points, keeping evidence ids and observed timestamps.',
        'Cluster listings and attributes into niche candidates.',
        'Score demand signals, competition density and evidence coverage per niche.',
      ],
      policies: [
        'niche needs ≥2 listings or one explicit demand signal; single listing is an observation, not a niche; trend needs ≥2 time points.',
      ],
      stops: [
        'No candidate reaches the niche threshold: publish inconclusive and list the observations you have.',
        'A source returns empty or EXTRACTION_FAILED twice: stop that source and record why.',
      ],
      runState: [
        '`coverage.listings` below 2 caps niche claims; `coverage.observationPoints` below 2 caps trend claims.',
      ],
    },
    ['Every demand signal must cite evidence ids.', 'Never treat review counts as sales.'],
    [
      'Without trends, still cluster listings but set trend direction unknown and lower confidence.',
      'Without sales data, do not produce a sales conclusion.',
    ],
    'DiscoveryResult with niche id, name, keywords, related products, trend direction, demand signals, hypothesis and confidence.',
  ),
  builtin(
    'customer-market-analysis',
    'Explain who buys the product and why, using review and market evidence.',
    ['get_listing_reviews', 'get_listing_detail', 'estimate_market_demand'],
    'Answer who the customer is, from which countries they buy, and what motivates them.',
    {
      plan: [
        'Cluster review themes into scenarios, motivations and pain points.',
        'Map scenarios to customer segments with evidence ids per segment.',
        'Assess price sensitivity from observed prices and review evidence only.',
      ],
      policies: [
        'review themes are not sales; no reviews → `customerEvidence = unknown`; never infer demographics from names.',
      ],
      stops: [
        'No reviews readable: stop the customer analysis and keep `customerEvidence = unknown`.',
        'New reviews stop producing new themes: stop collecting.',
      ],
      runState: ['`coverage.reviews` of zero means every customer segment is a hypothesis.'],
    },
    [
      'Demographic fields such as age, income and gender may appear only with direct evidence.',
      'Quote evidence ids for every customer segment and pain point.',
    ],
    [
      'Without demographic evidence, return unknown instead of inventing a persona.',
      'Without review data, report that the customer profile cannot be established.',
    ],
    'CustomerProfile with country distribution, segments, scenarios, motivations, pain points, price sensitivity and unknowns.',
  ),
  builtin(
    'market-validation',
    'Assess whether demand exists and how the market is performing.',
    ['estimate_market_demand', 'analyze_market_growth', 'analyze_seasonality'],
    'Answer how well the product sells and whether demand is durable.',
    {
      plan: [
        'Establish demand from search, review and listing evidence.',
        'Count competing products and compare prices and review bases.',
        'Describe growth and seasonality with at least two time points.',
      ],
      policies: [
        'search volume, review count and sales are different metrics; growth needs two points; price band comes from persisted listings only.',
      ],
      stops: [
        'One time point and no sales source: publish inconclusive with the metrics you have.',
        'A dimension returns unsupported twice: stop it and list it as unverified.',
      ],
      runState: [
        '`coverage.observationPoints` below 2 forces growth and seasonality to unknown.',
        'Low `coverage.priced` weakens every price-band claim.',
      ],
    },
    [
      'Report sales or revenue only when the source provides them or an explicit estimation method is stated.',
      'Keep search volume, review count and sales as distinct metrics.',
    ],
    [
      'Without sales data, report demand qualitatively and mark sales unknown.',
      'Without two time points, report growth and seasonality as unknown.',
    ],
    'ValidationResult with demand level, product count, price and review ranges, growth, seasonality, metric definitions and confidence.',
  ),
  builtin(
    'competition-analysis',
    'Measure competitive intensity, concentration and product gaps.',
    [
      'analyze_competition',
      'analyze_seller_concentration',
      'discover_product_gaps',
      'search_marketplace_products',
    ],
    'Answer how crowded the market is and where differentiation is possible.',
    {
      plan: [
        'Describe supply and the price distribution.',
        'Identify head listings and sellers with their evidence ids.',
        'Measure concentration and homogeneity.',
        'Name gaps only where the sample supports them.',
      ],
      policies: [
        'comment concentration is not sales share; top-seller claims cite listing/seller evidence; <10 listings is directional only; a gap requires observable attribute differences.',
      ],
      stops: [
        'Under 10 listings: stop refining and publish directional findings with a warning.',
        'No history: stop discussing intensifying or softening competition.',
      ],
      runState: [
        '`coverage.listings` below 10 is directional only; `coverage.sellers` of zero blocks seller concentration.',
      ],
    },
    [
      'Review concentration is not sales share and must be labelled as review concentration.',
      'Warn when the sample is too small to support a conclusion.',
    ],
    [
      'With a small sample, output a warning and lower confidence.',
      'Without seller data, do not claim seller concentration.',
    ],
    'CompetitionResult with supply, price bands, head listings, concentration, homogeneity, gaps, warnings and confidence.',
  ),
  builtin(
    'product-profitability',
    'Evaluate unit economics, break-even and pricing scenarios.',
    [
      'calculate_unit_economics',
      'calculate_platform_fees',
      'simulate_pricing',
      'compare_market_profitability',
    ],
    'Answer whether the product can be profitable after realistic costs.',
    {
      plan: [
        'Collect cost inputs and platform fee rules, labelling currency and estimates.',
        'Calculate contribution margin and break-even.',
        'Simulate price and cost scenarios.',
        'Explain which inputs dominate the result.',
      ],
      policies: [
        'missing price blocks profit; fee rules must state platform/market/effective date; estimated costs are labeled.',
      ],
      stops: [
        'Missing target price or a key cost: stop and publish the inputs still needed.',
        'Fee rules without platform, market or effective date: stop before net profit.',
      ],
      runState: [
        'Low `coverage.priced` weakens profit inputs.',
        '`landed_cost` and `platform_fees` stay unknown until a real input replaces them.',
      ],
    },
    [
      'All numbers come from the profit engine; never calculate fees in the prompt.',
      'Without a supplier quote, do not invent a purchase cost.',
    ],
    [
      'Without supplier quotes, report landed cost as unknown and withhold profit conclusions.',
      'Without fee rules, mark platform fees unknown.',
    ],
    'ProfitabilityResult with cost inputs, fee assumptions, unit economics, break-even, scenarios, evidence ids and unknowns.',
  ),
  builtin(
    'market-entry-strategy',
    'Combine discovery, customer, validation, competition and profit findings into an entry plan.',
    [
      'generate_market_entry_plan',
      'search_suppliers',
      'generate_product_concepts',
      'recommend_differentiation',
    ],
    'Answer how to enter the market with a concrete, evidence-backed plan.',
    {
      plan: [
        'Reuse the five upstream artifacts instead of recomputing them.',
        'Define the product concept and differentiation.',
        'Cover sourcing, pricing, listing, marketing, risks and next actions.',
      ],
      policies: [
        'strategy is assembled from artifacts; no supplier or margin claim without evidence; unverified assumptions are listed.',
      ],
      stops: [
        'A missing or stale profit artifact stops final pricing and margin promises.',
        'No supplier data: stop sourcing advice and keep "get quotes" as an action.',
      ],
      runState: [
        'Read artifact kind and status; a stale artifact must be recomputed before reuse.',
        'Carry upstream unknowns through to the plan.',
      ],
    },
    [
      'Every recommendation must cite evidence.',
      'Without supplier data, do not invent supplier names, prices or capacity.',
    ],
    [
      'Mark the plan conditional when upstream analyses are missing.',
      'Do not recommend sourcing a product whose cost is unknown.',
    ],
    'MarketEntryPlan with concept, differentiation, sourcing, pricing, listing, marketing, risks, actions and evidence ids.',
  ),
  builtin(
    'etsy-marketplace-research',
    'Research Etsy pages through the supported adapter without bypassing controls.',
    [
      'search_marketplace_products',
      'get_listing_detail',
      'get_listing_reviews',
      'get_listing_observations',
    ],
    'Explain what Etsy evidence the adapter can collect and how to use it safely.',
    {
      plan: [
        'Identify the page type before extraction: search, listing, shop or review.',
        'Collect search, detail and review evidence with observed timestamps.',
        'Repeat observations when price or review change matters.',
      ],
      policies: [
        'only public pages; selector failures → `EXTRACTION_FAILED`; never bypass controls; observations carry `observedAt`.',
      ],
      stops: [
        'Captcha, login wall or 401/403/429: stop the page and return CONNECTOR_UNAVAILABLE.',
        'Two consecutive empty extractions: stop and report EXTRACTION_FAILED.',
      ],
      runState: [
        'Read `gaps[].message` and `gaps[].blocks`, then choose the next collection call from the registered tools yourself.',
        'Platform metrics the adapter does not expose stay unknown.',
      ],
    },
    [
      'Do not claim metrics the adapter does not expose, such as true sales or private seller data.',
      'Never bypass a captcha, rate limit or access control.',
    ],
    [
      'When a page is blocked, return the available partial evidence and a stop reason.',
      'When selectors are stale, report extraction failure instead of guessing.',
    ],
    'PlatformEvidence with page type, collected fields, unavailable metrics, calibration date and stop reason when blocked.',
  ),
  builtin(
    'temu-marketplace-research',
    'Research Temu pages through the supported adapter without bypassing controls.',
    [
      'search_marketplace_products',
      'get_listing_detail',
      'get_listing_reviews',
      'get_listing_observations',
    ],
    'Explain what Temu evidence the adapter can collect and how to use it safely.',
    {
      plan: [
        'Identify the page type before extraction: search, product, store or review.',
        'Collect search, detail and review evidence with observed timestamps.',
        'Repeat observations when price or review change matters.',
      ],
      policies: [
        'only public pages; selector failures → `EXTRACTION_FAILED`; never bypass controls; observations carry `observedAt`.',
      ],
      stops: [
        'Captcha, login wall or 401/403/429: stop the page and return CONNECTOR_UNAVAILABLE.',
        'Two consecutive empty extractions: stop and report EXTRACTION_FAILED.',
      ],
      runState: [
        'Read `gaps[].message` and `gaps[].blocks`, then choose the next collection call from the registered tools yourself.',
        'Platform metrics the adapter does not expose stay unknown.',
      ],
    },
    [
      'Do not claim metrics the adapter does not expose, such as true sales or private seller data.',
      'Never bypass a captcha, rate limit or access control.',
    ],
    [
      'When a page is blocked, return the available partial evidence and a stop reason.',
      'When selectors are stale, report extraction failure instead of guessing.',
    ],
    'PlatformEvidence with page type, collected fields, unavailable metrics, calibration date and stop reason when blocked.',
  ),
];
