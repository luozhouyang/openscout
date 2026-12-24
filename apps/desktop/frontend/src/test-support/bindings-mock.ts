const serviceNames = [
  'AIProviderService',
  'ComparisonService',
  'DashboardService',
  'DatabaseService',
  'DiscoveryService',
  'EvidenceService',
  'ExtensionService',
  'IntegrationsService',
  'KeywordsService',
  'ListingsService',
  'MarketService',
  'MarketWatchService',
  'OpportunitiesService',
  'PlatformsService',
  'ProductIntelligenceService',
  'ProductsService',
  'ProfitService',
  'TaskService',
  'TaskCommandService',
  'SellersService',
  'SettingsService',
  'SocialService',
  'SourcingService',
  'SystemService',
  'TrackingService',
  'OpsAdsService',
  'OpsLogisticsService',
  'OpsOrdersService',
  'OpsProductsService',
  'OpsStoresService',
  'OpsSuppliersService',
  'TrendsService',
] as const;

export type BindingInvoker = (path: string, ...args: unknown[]) => unknown;

/**
 * Builds a mock for src/lib/bindings where every generated service method
 * forwards to invoke("ServiceName.MethodName", ...args). Methods are cached so
 * repeated calls on the same service/method stay predictable.
 */
export function createBindingsMock(invoke: BindingInvoker): Record<string, unknown> {
  const makeService = (service: string) => {
    const methods: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
    return new Proxy(methods, {
      get(target, property) {
        if (typeof property !== 'string' || property === 'then') {
          return undefined;
        }
        if (!(property in target)) {
          target[property] = (...args: unknown[]) =>
            Promise.resolve().then(() => invoke(`${service}.${property}`, ...args));
        }
        return target[property];
      },
    });
  };
  return Object.fromEntries(serviceNames.map((name) => [name, makeService(name)]));
}
