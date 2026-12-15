export interface MarketDefinition {
  countryCode: string;
  name: string;
  currency: string;
  language?: string;
}

export const MARKET_DEFINITIONS: Readonly<Record<string, MarketDefinition>> = Object.freeze({
  US: { countryCode: 'US', name: 'United States', currency: 'USD', language: 'en' },
  GB: { countryCode: 'GB', name: 'United Kingdom', currency: 'GBP', language: 'en' },
  UK: { countryCode: 'GB', name: 'United Kingdom', currency: 'GBP', language: 'en' },
  DE: { countryCode: 'DE', name: 'Germany', currency: 'EUR', language: 'de' },
  FR: { countryCode: 'FR', name: 'France', currency: 'EUR', language: 'fr' },
  CA: { countryCode: 'CA', name: 'Canada', currency: 'CAD', language: 'en' },
  AU: { countryCode: 'AU', name: 'Australia', currency: 'AUD', language: 'en' },
  SG: { countryCode: 'SG', name: 'Singapore', currency: 'SGD', language: 'en' },
});

export function resolveMarketDefinition(
  raw: string | undefined,
): (MarketDefinition & { id: string }) | undefined {
  const key = raw?.trim().toUpperCase();
  if (key === undefined || key.length === 0) return undefined;
  const definition = MARKET_DEFINITIONS[key];
  return definition === undefined ? undefined : { id: key, ...definition };
}

export type MarketMatch = 'matched' | 'legacy' | 'other';

/** Tagged listings must match the market (UK/GB alias); untagged rows fall back by currency. */
export function marketMatchesListing(
  listing: { marketId?: string | undefined; currency?: string | undefined },
  market: { id: string; countryCode?: string | undefined; currency: string },
): MarketMatch {
  const code = listing.marketId?.trim().toUpperCase();
  if (code === undefined || code.length === 0) {
    return listing.currency?.trim().toUpperCase() === market.currency.trim().toUpperCase()
      ? 'legacy'
      : 'other';
  }
  const marketKey = market.id.trim().toUpperCase();
  const aliases =
    marketKey === 'GB' || marketKey === 'UK'
      ? ['GB', 'UK']
      : [market.countryCode ?? market.id].map((value) => value.trim().toUpperCase());
  return aliases.includes(code) ? 'matched' : 'other';
}
