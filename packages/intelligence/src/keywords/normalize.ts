/**
 * Shared keyword text normalization.
 *
 * Discovery clustering, product keyword matching and keyword candidate
 * extraction all use these helpers so stopword, accent and singularization
 * behavior stays identical across the product.
 */

/** Built-in English stopwords removed from comparable keyword tokens. */
export const DEFAULT_KEYWORD_STOP_WORDS: ReadonlySet<string> = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'for',
  'from',
  'in',
  'into',
  'is',
  'it',
  'its',
  'of',
  'on',
  'or',
  'our',
  'that',
  'the',
  'their',
  'this',
  'to',
  'with',
  'your',
]);

/** Simple English singularization; intentionally conservative. */
export function singularizeKeywordToken(token: string): string {
  if (token.length <= 3) {
    return token;
  }
  if (token.endsWith('ies') && token.length > 4) {
    return `${token.slice(0, -3)}y`;
  }
  if (
    token.endsWith('sses') ||
    token.endsWith('shes') ||
    token.endsWith('ches') ||
    token.endsWith('xes') ||
    token.endsWith('zes')
  ) {
    return token.slice(0, -2);
  }
  if (token.endsWith('ss') || token.endsWith('us') || token.endsWith('is')) {
    return token;
  }
  if (token.endsWith('s')) {
    return token.slice(0, -1);
  }
  return token;
}

/** Normalizes free text into comparable keyword tokens. */
export function keywordTokens(text: string, extraStopWords: readonly string[] = []): string[] {
  const stopWords =
    extraStopWords.length > 0
      ? new Set([
          ...DEFAULT_KEYWORD_STOP_WORDS,
          ...extraStopWords.map((word) => word.toLowerCase()),
        ])
      : DEFAULT_KEYWORD_STOP_WORDS;

  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0)
    .filter((token) => !stopWords.has(token))
    .map(singularizeKeywordToken);
}

/**
 * Canonical comparable keyword phrase:
 * lowercase, accent-folded normalized tokens joined by single spaces.
 *
 * Text with no usable Latin alphanumeric tokens normalizes to an empty string;
 * no token is invented for it.
 */
export function normalizeKeywordKey(text: string): string {
  return keywordTokens(text).join(' ');
}

/** Trimmed, whitespace-collapsed text used for a stored keyword term. */
export function normalizeKeywordDisplay(term: string): string {
  return term.trim().replace(/\s+/gu, ' ');
}
