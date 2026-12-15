import {
  extractThemesFromTexts,
  type ReviewTheme,
  type ThemeExtractionOptions,
  type ThemeTextInput,
} from './themes.ts';

/**
 * Extracts themes from social comment text. Comments carry no rating, so the
 * sentiment is fixed to `neutral` instead of being inferred from wording.
 */
export function extractCommentThemes(
  comments: readonly ThemeTextInput[],
  options: ThemeExtractionOptions = {},
): ReviewTheme[] {
  return extractThemesFromTexts(comments, options, () => 'neutral');
}
