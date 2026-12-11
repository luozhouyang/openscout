/**
 * Lightweight pre-flight block detection shared by every adapter.
 *
 * Adapter-level checks only run after the page type is recognized and the
 * readiness selectors have rendered. Captcha/interstitial pages usually have
 * neither, so that path can wait for a timeout and then report a generic
 * `EXTRACTION_FAILED`. This detector runs before readiness and uses only
 * strong, page-level markers (never broad body text), so it cannot turn a
 * normal product page into a false positive.
 */
export type BlockedPageReason = 'captcha' | 'challenge' | 'access_denied';

export interface BlockedPage {
  reason: BlockedPageReason;
  code: 'CAPTCHA' | 'FORBIDDEN';
  message: string;
}

const CAPTCHA_SELECTORS: readonly string[] = [
  '#captcha-container',
  '[data-testid="captcha"]',
  '.captcha-container',
  'iframe[src*="captcha"]',
  '[data-testid*="captcha"]',
  '[class*="captcha"]',
];

const FORBIDDEN_SELECTORS: readonly string[] = [
  '[data-error-code="403"]',
  '[data-error-code="429"]',
  '[data-page="error"]',
];

const CAPTCHA_TEXT =
  /just a moment|verify (that )?you are (a )?human|security verification|checking your browser/i;
const CHALLENGE_TEXT = /just a moment|checking your browser/i;
const FORBIDDEN_TEXT = /access denied|403 forbidden|too many requests|request blocked/i;

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function hasAny(document: Document, selectors: readonly string[]): boolean {
  return selectors.some((selector) => {
    try {
      return document.querySelector(selector) !== null;
    } catch {
      // A malformed selector must not disable the remaining checks.
      return false;
    }
  });
}

function headingText(document: Document): string {
  const headings = [...document.querySelectorAll('h1, h2')]
    .map((element) => element.textContent ?? '')
    .join(' ');
  return collapseWhitespace(`${document.title ?? ''} ${headings}`);
}

/**
 * Returns the block classification for the current document, if any.
 *
 * Captcha/challenge markers win over access-denied markers so a page that
 * contains both is paused for user verification rather than reported as a
 * hard 403.
 */
export function detectBlockedPage(document: Document): BlockedPage | undefined {
  const text = headingText(document);

  if (hasAny(document, CAPTCHA_SELECTORS)) {
    return {
      reason: 'captcha',
      code: 'CAPTCHA',
      message: 'The page requires human verification before it can be extracted',
    };
  }

  if (CAPTCHA_TEXT.test(text)) {
    return {
      reason: CHALLENGE_TEXT.test(text) ? 'challenge' : 'captcha',
      code: 'CAPTCHA',
      message: 'The page requires human verification before it can be extracted',
    };
  }

  if (hasAny(document, FORBIDDEN_SELECTORS) || FORBIDDEN_TEXT.test(text)) {
    return {
      reason: 'access_denied',
      code: 'FORBIDDEN',
      message: 'The page is blocked or access was denied',
    };
  }

  return undefined;
}
