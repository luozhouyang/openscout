import type { McpServices } from '../services.ts';
import { ToolRegistry, type McpToolDefinition } from '../tool-registry.ts';
import { resolveToolset, type ToolsetName } from '../toolset.ts';
import { entryStrategyTools } from './entry-strategy.ts';
import { marketIntelligenceTools } from './market-intelligence.ts';
import { marketplaceTools } from './marketplace.ts';
import { productTools } from './products.ts';
import { profitTools } from './profit.ts';
import { researchManagementTools } from './research-management.ts';
import { researchRunTools } from './research-run.ts';
import { socialTools } from './social.ts';
import { trendTools } from './trends.ts';

export interface ToolRegistryOptions {
  /** Which tool-surface budget to expose; defaults to the full 42-tool set. */
  toolset?: ToolsetName;
}

/** The 42 §13.3 tools (33 original + 4 social + 5 product), in canonical group order. */
export function createResearchToolDefinitions(services: McpServices): McpToolDefinition[] {
  return [
    ...marketplaceTools(services),
    ...trendTools(services),
    ...marketIntelligenceTools(services),
    ...profitTools(services),
    ...entryStrategyTools(services),
    ...researchManagementTools(services),
    ...researchRunTools(services),
    ...socialTools(services),
    ...productTools(services),
  ];
}

export function registerResearchTools(
  registry: ToolRegistry,
  services: McpServices,
  options: ToolRegistryOptions = {},
): ToolRegistry {
  const definitions = resolveToolset(
    options.toolset ?? 'full',
    createResearchToolDefinitions(services),
  );
  for (const definition of definitions) {
    registry.register(definition);
  }
  return registry;
}

export function createToolRegistry(
  services: McpServices,
  options: ToolRegistryOptions = {},
): ToolRegistry {
  return registerResearchTools(new ToolRegistry(), services, options);
}

export {
  entryStrategyTools,
  marketIntelligenceTools,
  marketplaceTools,
  productTools,
  profitTools,
  researchManagementTools,
  researchRunTools,
  socialTools,
  trendTools,
};
export { ToolRegistry } from '../tool-registry.ts';
