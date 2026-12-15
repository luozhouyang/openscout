import type {
  IpcInput,
  IpcOutput,
  KeywordDetail,
  KeywordListInput,
  KeywordListResult,
  KeywordMetricImportRequest,
  KeywordMetricImportResult,
  ProductKeywordsResult,
} from '@product-scout/contracts';
import { AppError } from '@product-scout/shared';

/**
 * `keywords.*` IPC handlers for keyword research.
 *
 * Every handler delegates to `KeywordService` through the narrow port below
 * and leaves its input untouched. The router wraps each handler with `fromMap`,
 * which validates input and output against the contract's `IpcMap` schemas.
 *
 * `get` maps a missing keyword to `KEYWORD_NOT_FOUND` because the contract has
 * no not-found variant and the keyword detail page keys its empty state off it.
 */
export const KEYWORDS_IPC_CHANNELS = [
  'keywords.list',
  'keywords.get',
  'keywords.getProductKeywords',
  'keywords.extractProductKeywords',
  'keywords.importMetrics',
] as const;

export type KeywordIpcChannel = (typeof KEYWORDS_IPC_CHANNELS)[number];

export type KeywordsIpcHandlers = {
  [K in KeywordIpcChannel]: (input: IpcInput<K>) => Promise<IpcOutput<K>>;
};

/**
 * The `KeywordService` surface these handlers need. Signatures mirror the
 * service's public methods: ids travel positionally and list inputs stay one
 * options object.
 */
export interface KeywordsServicePort {
  list(input: KeywordListInput): KeywordListResult;
  get(id: string): KeywordDetail | undefined;
  getProductKeywords(productId: string): ProductKeywordsResult;
  extractProductKeywords(productId: string): ProductKeywordsResult;
  importMetrics(input: KeywordMetricImportRequest): KeywordMetricImportResult;
}

export function createKeywordsIpcHandlers(deps: {
  keywords: KeywordsServicePort;
}): KeywordsIpcHandlers {
  const requireDetail = (id: string): KeywordDetail => {
    const detail = deps.keywords.get(id);
    if (detail === undefined) {
      throw new AppError('INVALID_INPUT', `KEYWORD_NOT_FOUND: keyword ${id} does not exist`, {
        context: { reason: 'not_found', keywordId: id },
      });
    }
    return detail;
  };

  return {
    'keywords.list': async (input) => deps.keywords.list(input),
    'keywords.get': async (input) => requireDetail(input.id),
    'keywords.getProductKeywords': async (input) =>
      deps.keywords.getProductKeywords(input.productId),
    'keywords.extractProductKeywords': async (input) =>
      deps.keywords.extractProductKeywords(input.productId),
    'keywords.importMetrics': async (input) => deps.keywords.importMetrics(input),
  };
}
