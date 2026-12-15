/**
 * Deterministic review theme extraction.
 *
 * A theme is a frequently repeated unigram/bigram taken from review text. It is
 * reported only together with the reviews (and therefore the evidence ids) that
 * support it; nothing is inferred beyond what the reviews actually say.
 */

export type ReviewSentiment = 'positive' | 'negative' | 'neutral' | 'mixed';

export interface ThemeTextInput {
  id?: string;
  content: string;
  evidenceId?: string;
}

export interface ReviewInput extends ThemeTextInput {
  rating?: number;
}

export interface ReviewTheme {
  theme: string;
  sentiment: ReviewSentiment;
  count: number;
  evidenceIds: string[];
}

export interface ThemeExtractionOptions {
  /** Minimum number of reviews a theme must appear in. Defaults to 2. */
  minCount?: number;
  /** Maximum number of themes returned. Defaults to 20. */
  maxThemes?: number;
  /** Extra stopwords appended to the built-in list. */
  stopwords?: readonly string[];
}

export const DEFAULT_STOPWORDS: readonly string[] = [
  'a',
  'about',
  'after',
  'again',
  'all',
  'also',
  'am',
  'an',
  'and',
  'any',
  'are',
  'as',
  'at',
  'be',
  'because',
  'been',
  'before',
  'being',
  'both',
  'but',
  'by',
  'can',
  'could',
  'did',
  'do',
  'does',
  'doing',
  'done',
  'down',
  'during',
  'each',
  'even',
  'ever',
  'every',
  'few',
  'for',
  'from',
  'further',
  'get',
  'got',
  'had',
  'has',
  'have',
  'having',
  'he',
  'her',
  'here',
  'hers',
  'him',
  'his',
  'how',
  'i',
  'if',
  'in',
  'into',
  'is',
  'it',
  'its',
  'just',
  'me',
  'more',
  'most',
  'much',
  'my',
  'no',
  'nor',
  'not',
  'now',
  'of',
  'off',
  'on',
  'once',
  'only',
  'or',
  'other',
  'our',
  'ours',
  'out',
  'over',
  'own',
  'same',
  'she',
  'should',
  'so',
  'some',
  'such',
  'than',
  'that',
  'the',
  'their',
  'theirs',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'through',
  'to',
  'too',
  'under',
  'until',
  'up',
  'very',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'while',
  'who',
  'why',
  'will',
  'with',
  'would',
  'you',
  'your',
  'yours',
  // Generic commerce nouns carry no theme on their own.
  'buy',
  'bought',
  'item',
  'items',
  'order',
  'ordered',
  'product',
  'products',
  'purchase',
  'purchased',
  'seller',
  'thing',
  'things',
];

const POSITIVE_WORDS = new Set([
  'amazing',
  'awesome',
  'beautiful',
  'best',
  'comfortable',
  'cozy',
  'cute',
  'durable',
  'easy',
  'excellent',
  'favorite',
  'fine',
  'gift',
  'gorgeous',
  'great',
  'happy',
  'love',
  'lovely',
  'loved',
  'loving',
  'nice',
  'perfect',
  'pleased',
  'quality',
  'recommend',
  'satisfied',
  'soft',
  'sturdy',
  'warm',
  'well',
  'work',
]);

const NEGATIVE_WORDS = new Set([
  'awful',
  'bad',
  'break',
  'broke',
  'broken',
  'cheap',
  'damaged',
  'defect',
  'defective',
  'disappointed',
  'faded',
  'flimsy',
  'hate',
  'horrible',
  'loose',
  'missing',
  'poor',
  'returned',
  'rip',
  'ripped',
  'rough',
  'scratch',
  'scratched',
  'smell',
  'smelled',
  'smells',
  'tear',
  'terrible',
  'tight',
  'torn',
  'uncomfortable',
  'waste',
  'weak',
  'wrong',
]);

const NEGATORS = new Set([
  'barely',
  'cannot',
  'cant',
  'couldnt',
  'didnt',
  'doesnt',
  'dont',
  'hardly',
  'hasnt',
  'havent',
  'isnt',
  'never',
  'none',
  'not',
  'nothing',
  'shouldnt',
  'wasnt',
  'werent',
  'without',
  'wont',
  'wouldnt',
]);

/** How many following tokens a negator can flip. */
const NEGATION_WINDOW = 3;

const PLURAL_EXCEPTIONS = new Set([
  'jeans',
  'leggings',
  'news',
  'pants',
  'scissors',
  'series',
  'shorts',
  'species',
]);

interface Candidate {
  text: string;
  size: 1 | 2;
  reviewIndexes: Set<number>;
}

function normalizeWord(word: string): string {
  if (PLURAL_EXCEPTIONS.has(word)) {
    return word;
  }
  if (word.length > 4 && word.endsWith('ies')) {
    return `${word.slice(0, -3)}y`;
  }
  if (/(ches|shes|xes|zes|ses)$/.test(word)) {
    return word.slice(0, -2);
  }
  if (/(ss|us|is)$/.test(word)) {
    return word;
  }
  if (word.length > 3 && word.endsWith('s')) {
    return word.slice(0, -1);
  }
  return word;
}

function tokenizeWords(text: string): string[][] {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .split(/[.!?;:\n\r]+/)
    .map((sentence) =>
      sentence
        .replace(/['’]/g, '')
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token.length >= 3 && /\p{L}/u.test(token))
        .map(normalizeWord),
    );
}

/**
 * Lexicon sentiment with a short negation window. Used only when a review has
 * no rating; "not great" therefore scores negative rather than positive.
 */
function textSentiment(content: string): Exclude<ReviewSentiment, 'mixed'> {
  let score = 0;

  for (const sentence of tokenizeWords(content)) {
    let negationsLeft = 0;
    for (const word of sentence) {
      if (NEGATORS.has(word)) {
        negationsLeft = NEGATION_WINDOW;
        continue;
      }

      let polarity = 0;
      if (POSITIVE_WORDS.has(word)) {
        polarity = 1;
      } else if (NEGATIVE_WORDS.has(word)) {
        polarity = -1;
      }

      if (polarity !== 0) {
        score += negationsLeft > 0 ? -polarity : polarity;
      }
      if (negationsLeft > 0) {
        negationsLeft -= 1;
      }
    }
  }

  if (score > 0) {
    return 'positive';
  }
  if (score < 0) {
    return 'negative';
  }
  return 'neutral';
}

function reviewSentiment(review: ReviewInput): Exclude<ReviewSentiment, 'mixed'> {
  const rating = review.rating;
  if (typeof rating === 'number' && Number.isFinite(rating) && rating >= 0 && rating <= 5) {
    if (rating <= 2) {
      return 'negative';
    }
    if (rating >= 4) {
      return 'positive';
    }
    return 'neutral';
  }

  return textSentiment(review.content);
}

function evidenceIdFor(review: ThemeTextInput): string | undefined {
  const evidenceId = (review.evidenceId ?? '').trim() || (review.id ?? '').trim();
  return evidenceId.length > 0 ? evidenceId : undefined;
}

function addCandidate(
  candidates: Map<string, Candidate>,
  text: string,
  size: 1 | 2,
  reviewIndex: number,
): void {
  const key = `${size}:${text}`;
  const existing = candidates.get(key);
  if (existing) {
    existing.reviewIndexes.add(reviewIndex);
    return;
  }
  candidates.set(key, { text, size, reviewIndexes: new Set([reviewIndex]) });
}

function mergeSentiments(
  sentiments: readonly Exclude<ReviewSentiment, 'mixed'>[],
): ReviewSentiment {
  let positive = 0;
  let negative = 0;
  for (const sentiment of sentiments) {
    if (sentiment === 'positive') {
      positive += 1;
    }
    if (sentiment === 'negative') {
      negative += 1;
    }
  }

  if (positive > 0 && negative > 0) {
    const total = positive + negative;
    const majority = Math.max(positive, negative);
    if (majority / total >= 2 / 3) {
      return positive > negative ? 'positive' : 'negative';
    }
    return 'mixed';
  }
  if (positive > 0) {
    return 'positive';
  }
  if (negative > 0) {
    return 'negative';
  }
  return 'neutral';
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

/**
 * Extracts repeated, evidence-backed themes from text inputs with an explicit
 * sentiment resolver.
 *
 * Deterministic: same inputs and options always produce the same ordered list.
 * No demographic, age, income or gender attributes are ever derived here.
 */
export function extractThemesFromTexts(
  inputs: readonly ThemeTextInput[],
  options: ThemeExtractionOptions = {},
  sentimentFor: (input: ThemeTextInput) => Exclude<ReviewSentiment, 'mixed'> = (input) =>
    textSentiment(input.content),
): ReviewTheme[] {
  const minCount = positiveInteger(options.minCount, 2);
  const maxThemes =
    typeof options.maxThemes === 'number' && Number.isFinite(options.maxThemes)
      ? Math.max(0, Math.floor(options.maxThemes))
      : 20;
  if (maxThemes === 0 || inputs.length === 0) {
    return [];
  }

  const stopwords = new Set([...DEFAULT_STOPWORDS, ...NEGATORS]);
  for (const extra of options.stopwords ?? []) {
    const normalized = extra.trim().toLowerCase();
    if (normalized.length > 0) {
      stopwords.add(normalized);
    }
  }

  // A review without any evidence id cannot ground a theme; drop it up front so
  // counts, evidence and the minimum-frequency threshold all describe the same
  // grounded review set.
  const grounded = inputs
    .map((review) => ({ review, evidenceId: evidenceIdFor(review) }))
    .filter((entry): entry is { review: ThemeTextInput; evidenceId: string } => {
      return entry.evidenceId !== undefined;
    });
  if (grounded.length === 0) {
    return [];
  }

  const candidates = new Map<string, Candidate>();
  const sentiments: Exclude<ReviewSentiment, 'mixed'>[] = [];

  grounded.forEach(({ review }, reviewIndex) => {
    sentiments.push(sentimentFor(review));
    const documentUnigrams = new Set<string>();
    const documentBigrams = new Set<string>();

    for (const sentence of tokenizeWords(review.content)) {
      for (const word of sentence) {
        if (!stopwords.has(word)) {
          documentUnigrams.add(word);
        }
      }
      // Bigrams only join words that were adjacent before stopword removal, so a
      // removed negation ("not worth the money") can never be spliced away.
      for (let index = 0; index + 1 < sentence.length; index += 1) {
        const first = sentence[index];
        const second = sentence[index + 1];
        if (!first || !second || stopwords.has(first) || stopwords.has(second)) {
          continue;
        }
        documentBigrams.add(`${first} ${second}`);
      }
    }

    for (const unigram of documentUnigrams) {
      addCandidate(candidates, unigram, 1, reviewIndex);
    }
    for (const bigram of documentBigrams) {
      addCandidate(candidates, bigram, 2, reviewIndex);
    }
  });

  // A bigram that appears exactly as often as one of its words is more specific
  // and fully explains that word, so drop the redundant unigram.
  const suppressedUnigrams = new Set<string>();
  for (const candidate of candidates.values()) {
    if (candidate.size !== 2 || candidate.reviewIndexes.size < minCount) {
      continue;
    }
    for (const word of candidate.text.split(' ')) {
      const unigram = candidates.get(`1:${word}`);
      if (unigram && unigram.reviewIndexes.size === candidate.reviewIndexes.size) {
        suppressedUnigrams.add(word);
      }
    }
  }

  const qualified = [...candidates.values()].filter(
    (candidate) =>
      candidate.reviewIndexes.size >= minCount &&
      !(candidate.size === 1 && suppressedUnigrams.has(candidate.text)),
  );

  qualified.sort((left, right) => {
    if (left.reviewIndexes.size !== right.reviewIndexes.size) {
      return right.reviewIndexes.size - left.reviewIndexes.size;
    }
    if (left.size !== right.size) {
      return right.size - left.size;
    }
    return left.text < right.text ? -1 : left.text > right.text ? 1 : 0;
  });

  const themes: ReviewTheme[] = [];
  for (const candidate of qualified) {
    if (themes.length >= maxThemes) {
      break;
    }
    const indexes = [...candidate.reviewIndexes].sort((left, right) => left - right);
    const evidenceIds = new Set<string>();
    for (const index of indexes) {
      const evidenceId = grounded[index]?.evidenceId;
      if (evidenceId) {
        evidenceIds.add(evidenceId);
      }
    }
    if (evidenceIds.size === 0) {
      continue;
    }

    themes.push({
      theme: candidate.text,
      sentiment: mergeSentiments(indexes.map((index) => sentiments[index] ?? 'neutral')),
      count: candidate.reviewIndexes.size,
      evidenceIds: [...evidenceIds].sort(),
    });
  }

  return themes;
}

/**
 * Extracts repeated, evidence-backed themes from review text; sentiment comes
 * from the review rating when present, otherwise from the review lexicon.
 */
export function extractReviewThemes(
  reviews: readonly ReviewInput[],
  options: ThemeExtractionOptions = {},
): ReviewTheme[] {
  return extractThemesFromTexts(reviews, options, reviewSentiment);
}
