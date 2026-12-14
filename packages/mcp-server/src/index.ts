/**
 * MCP server package for product-intelligence research (§13.1, §13.3).
 *
 * The package exposes one source of truth — `ToolRegistry` — plus two adapters:
 * an in-process AI SDK client used by the desktop agent, and a stdio MCP server
 * used by external MCP clients. Both call injected application services; no
 * tool opens the database or the network directly.
 */

export {
  createInProcessClient,
  type InProcessMcpClient,
  type InProcessMcpClientOptions,
} from './in-process-client.ts';
export { scopeRuns, type ScopedResearchRuns } from './scoped-runs.ts';
export {
  createResearchMcpServer,
  MCP_SERVER_NAME,
  MCP_SERVER_VERSION,
  startStdioServer,
  type ResearchMcpServer,
  type ResearchMcpServerOptions,
} from './server.ts';
export { registerResources, RESEARCH_RESOURCES } from './resources.ts';
export type {
  EvidenceRepositoryPort,
  IntelligencePort,
  ListingRepositoryPort,
  McpServices,
  ObservationRepositoryPort,
  OpportunityRepositoryPort,
  ProductMcpPort,
  ProfitEnginePort,
  ProfitRepositoryPort,
  ReportEnginePort,
  ReportRepositoryPort,
  ResearchServicePort,
  SellerRepositoryPort,
} from './services.ts';
export {
  createResearchToolDefinitions,
  createToolRegistry,
  entryStrategyTools,
  marketIntelligenceTools,
  marketplaceTools,
  productTools,
  profitTools,
  registerResearchTools,
  researchManagementTools,
  trendTools,
  type ToolRegistryOptions,
} from './tools/index.ts';
export { CORE_TOOL_NAMES, resolveToolset, type CoreToolName, type ToolsetName } from './toolset.ts';
export {
  DEFAULT_TOOL_TIMEOUT_MS,
  defineTool,
  ToolRegistry,
  type McpToolDefinition,
  type ToolExecutionContext,
} from './tool-registry.ts';
