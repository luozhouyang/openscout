import type {
  IpcInput,
  IpcOutput,
  TrendImportRequest,
  TrendImportResult,
  TrendListingViewResult,
  TrendMarketView,
  TrendSourceDescriptor,
} from '@product-scout/contracts';

export interface TrendsService {
  importDocument(input: TrendImportRequest): TrendImportResult;
  getMarketView(input: IpcInput<'trends.getMarketView'>): TrendMarketView;
  getListingView(input: IpcInput<'trends.getListingView'>): TrendListingViewResult;
  listSources(): TrendSourceDescriptor[];
}

export interface TrendsIpcDependencies {
  trends: TrendsService;
}

export function createTrendsIpcHandlers(dependencies: TrendsIpcDependencies) {
  const { trends } = dependencies;
  return {
    'trends.import': async (
      input: IpcInput<'trends.import'>,
    ): Promise<IpcOutput<'trends.import'>> => trends.importDocument(input),
    'trends.getMarketView': async (
      input: IpcInput<'trends.getMarketView'>,
    ): Promise<IpcOutput<'trends.getMarketView'>> => trends.getMarketView(input),
    'trends.getListingView': async (
      input: IpcInput<'trends.getListingView'>,
    ): Promise<IpcOutput<'trends.getListingView'>> => trends.getListingView(input),
    'trends.listSources': async (
      _input: IpcInput<'trends.listSources'>,
    ): Promise<IpcOutput<'trends.listSources'>> => trends.listSources(),
  };
}

export type TrendsIpcHandlers = ReturnType<typeof createTrendsIpcHandlers>;
