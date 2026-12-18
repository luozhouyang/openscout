import type { CollectAction } from '@openscout/contracts';

export type MarketValidationCode = 'MARKET_MISMATCH' | 'MARKET_UNVERIFIED';

export type MarketValidation =
  | { ok: true }
  | { ok: false; code: MarketValidationCode; message: string };

/** Currencies for the markets offered by the desktop composer. */
const MARKET_CURRENCIES: Readonly<Record<string, string>> = {
  US: 'USD',
  UK: 'GBP',
  GB: 'GBP',
  DE: 'EUR',
  FR: 'EUR',
  CA: 'CAD',
  AU: 'AUD',
  SG: 'SGD',
};

function normalizeCurrency(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(trimmed) ? trimmed : undefined;
}

export function resolveExpectedCurrency(
  marketId: string | undefined,
  expectedCurrency: string | undefined,
): string | undefined {
  return (
    normalizeCurrency(expectedCurrency) ?? MARKET_CURRENCIES[(marketId ?? '').trim().toUpperCase()]
  );
}

function recordCurrency(record: unknown): string | undefined {
  if (typeof record !== 'object' || record === null || Array.isArray(record)) return undefined;
  const value = record as Record<string, unknown>;
  const price = value['price'];
  if (typeof price === 'object' && price !== null && !Array.isArray(price)) {
    const currency = normalizeCurrency((price as Record<string, unknown>)['currency']);
    if (currency !== undefined) return currency;
  }
  return normalizeCurrency(value['currency']);
}

/** Currency evidence exposed by page metadata or explicit data attributes. */
export function readPageCurrencyHints(document: Document): string[] {
  const hints = new Set<string>();
  const selectors = [
    'meta[property="og:price:currency"]',
    'meta[property="product:price:currency"]',
    'meta[itemprop="priceCurrency"]',
  ];
  for (const selector of selectors) {
    const node = document.querySelector(selector);
    const content = node?.getAttribute('content');
    const currency = normalizeCurrency(content);
    if (currency !== undefined) hints.add(currency);
  }
  for (const node of document.querySelectorAll('[data-currency-code], [data-currency]')) {
    const currency =
      normalizeCurrency(node.getAttribute('data-currency-code')) ??
      normalizeCurrency(node.getAttribute('data-currency'));
    if (currency !== undefined) hints.add(currency);
  }
  return [...hints];
}

export interface MarketConsistencyInput {
  records: readonly unknown[];
  action?: CollectAction | string | undefined;
  marketId?: string | undefined;
  expectedCurrency?: string | undefined;
  pageCurrencies?: readonly string[] | undefined;
}

/**
 * Strict market guard: collection fails instead of saving data rendered for a
 * different market/currency than the one selected on the desktop.
 */
export function validateMarketConsistency(input: MarketConsistencyInput): MarketValidation {
  const expected = resolveExpectedCurrency(input.marketId, input.expectedCurrency);
  if (expected === undefined) {
    return { ok: true };
  }
  const marketId = (input.marketId ?? '').trim().toUpperCase() || 'market';
  const observed = new Set<string>();
  for (const record of input.records) {
    const currency = recordCurrency(record);
    if (currency !== undefined) observed.add(currency);
  }
  for (const hint of input.pageCurrencies ?? []) {
    const currency = normalizeCurrency(hint);
    if (currency !== undefined) observed.add(currency);
  }

  const mismatched = [...observed].filter((currency) => currency !== expected);
  if (mismatched.length > 0) {
    return {
      ok: false,
      code: 'MARKET_MISMATCH',
      message: `Market mismatch: selected ${marketId} expects ${expected}, but the page returned ${mismatched.join(', ')}. Set the platform region/currency to ${marketId} (${expected}) or choose the matching market.`,
    };
  }

  const requiresCurrency =
    input.action === undefined || input.action === 'search' || input.action === 'listing_detail';
  if (requiresCurrency && observed.size === 0) {
    return {
      ok: false,
      code: 'MARKET_UNVERIFIED',
      message: `Market could not be verified: selected ${marketId} expects ${expected}, but the page did not expose a ${expected} price. Set the platform region/currency to ${marketId} (${expected}) and retry.`,
    };
  }
  return { ok: true };
}
