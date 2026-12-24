/**
 * Detection of explicit anti-bot pages during social capture.
 *
 * The detector is deliberately conservative: bare words such as "captcha" or
 * "challenge" are common in normal posts. Weak markers only count when they are
 * the entire page title, while unambiguous page-state phrases (for example
 * "verify you are human") also count in the first 2,000 characters of the body.
 */

/** Stable anti-bot code surfaced to the session/task stop path. */
export type SocialAntiBotCode = 'CAPTCHA' | 'CHALLENGE' | 'ACCESS_DENIED' | 'LOGIN_REQUIRED';

/** What the detector found and the bounded message to report. */
export interface SocialAntiBotDetection {
  code: SocialAntiBotCode;
  message: string;
}

/** The page text the detector reads; injectable for tests. */
export interface SocialAntiBotSource {
  title?: string;
  bodyText?: string;
}

/**
 * The title is capped to this length before matching. A longer title is prose,
 * not a block-page heading, so no phrase after this limit is inspected.
 */
const MAX_TITLE_LENGTH = 160;
/** Only the beginning of the body is inspected. */
const MAX_BODY_LENGTH = 2_000;

const CAPTCHA_ACTIONABLE_PATTERNS: readonly RegExp[] = [
  /\bverify (?:that )?you(?:'re| are) (?:a )?human\b/iu,
  /人机验证/u,
];
// Whole-title block-page shapes only. A normal title such as "验证你的邮箱地址"
// or "Captcha systems are getting harder" must not classify as a block page.
const CAPTCHA_TITLE_PATTERNS: readonly RegExp[] = [
  /^(?:please\s+)?(?:complete|solve|enter)\s+(?:the\s+)?captcha(?:\s+verification)?$/iu,
  /^captcha(?:\s+(?:required|verification))?$/iu,
  /^(?:请)?(?:完成|通过)?(?:人机)?验证(?:码)?$/u,
];

const CHALLENGE_ACTIONABLE_PATTERNS: readonly RegExp[] = [/\bunusual traffic\b/iu, /异常流量/u];
const CHALLENGE_TITLE_PATTERNS: readonly RegExp[] = [/^(?:security\s+)?challenge$/iu];

const ACCESS_DENIED_PATTERNS: readonly RegExp[] = [
  /\baccess denied\b/iu,
  /\btemporarily blocked\b/iu,
  /访问受限/u,
];

const LOGIN_TITLE_PATTERNS: readonly RegExp[] = [
  /^(?:log\s?in|sign\s?in)\b(?:\s*[|·•-].*)?$/iu,
  /^登录$/u,
];
const LOGIN_ACTIONABLE_PATTERNS: readonly RegExp[] = [
  /\blog\s?in to search for popular content\b/iu,
  /\b(?:log\s?in|sign\s?in) to (?:continue|see|view|search|watch|confirm)\b/iu,
  /\bplease (?:log\s?in|sign\s?in)\b/iu,
];

const MESSAGES: Readonly<Record<SocialAntiBotCode, string>> = {
  CAPTCHA: 'The page requires human verification before capture can continue.',
  CHALLENGE: 'The platform is challenging this session; stop and wait before retrying.',
  ACCESS_DENIED: 'The platform denied access to this page for the current session.',
  LOGIN_REQUIRED: 'The platform requires sign-in before social capture can continue.',
};

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

function matches(patterns: readonly RegExp[], text: string): boolean {
  return text.length > 0 && patterns.some((pattern) => pattern.test(text));
}

function detection(code: SocialAntiBotCode): SocialAntiBotDetection {
  return { code, message: MESSAGES[code] };
}

/**
 * Detects an explicit captcha, challenge or access-denied page.
 *
 * Weak markers (captcha/challenge/验证) must make up the whole capped title,
 * because a normal article title or body can mention them without being a block
 * page. Actionable phrases count in the title or capped body preview. Captcha
 * wins over challenge, which wins over access denied.
 */
export function detectSocialAntiBot(
  source: SocialAntiBotSource,
): SocialAntiBotDetection | undefined {
  const title = collapseWhitespace((source.title ?? '').slice(0, MAX_TITLE_LENGTH));
  const body = collapseWhitespace((source.bodyText ?? '').slice(0, MAX_BODY_LENGTH));
  const searchable = title.length === 0 ? body : `${title} ${body}`;

  if (matches(CAPTCHA_ACTIONABLE_PATTERNS, searchable) || matches(CAPTCHA_TITLE_PATTERNS, title)) {
    return detection('CAPTCHA');
  }

  if (
    matches(CHALLENGE_ACTIONABLE_PATTERNS, searchable) ||
    matches(CHALLENGE_TITLE_PATTERNS, title)
  ) {
    return detection('CHALLENGE');
  }

  if (matches(ACCESS_DENIED_PATTERNS, searchable)) {
    return detection('ACCESS_DENIED');
  }

  if (matches(LOGIN_ACTIONABLE_PATTERNS, searchable) || matches(LOGIN_TITLE_PATTERNS, title)) {
    return detection('LOGIN_REQUIRED');
  }

  return undefined;
}
