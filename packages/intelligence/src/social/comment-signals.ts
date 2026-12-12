/**
 * Deterministic comment pain-point signal.
 *
 * Repeated negative comment themes are a lead, not a measurement: the score is
 * the share of grounded comments that support a repeated negative theme, not
 * market-wide prevalence. Ungrounded comments (no evidence id) are dropped before
 * counting, so sample size and evidence always describe the same comment set.
 */

import type {
  SocialSignal,
  SocialPlatform,
  SocialSignalSubjectType,
} from '@product-scout/contracts';

import { extractReviewThemes } from '../customer/themes.ts';
import {
  createSocialSignalId,
  SOCIAL_SIGNAL_VERSION,
  type SocialSignalIdentity,
} from './signals.ts';

/** Grounded comments required before a pain point carries a score. */
export const DEFAULT_MIN_COMMENT_SIGNAL_SAMPLE = 10;

/** Sample size at which the sample-size confidence factor saturates. */
const FULL_CONFIDENCE_SAMPLE = 20;

/** Distinct negative themes at which the theme-count confidence factor saturates. */
const FULL_CONFIDENCE_THEMES = 3;

/**
 * Candidate theme cap for one subject's grounded comments. It must stay well
 * above the extractor's default of 20 so a real but low-frequency negative
 * theme is not crowded out by frequent praise before sentiment filtering. It is
 * finite so a pathological capture cannot make extraction unbounded.
 */
const MAX_COMMENT_THEMES = 500;

const COMMENT_PAIN_POINT_METHODOLOGY =
  'repeated negative comment themes; not market-wide prevalence';

export interface CommentSignalComment {
  id: string;
  text: string;
  evidenceId?: string | undefined;
}

export interface CommentSignalInput {
  subjectType: SocialSignalSubjectType;
  subjectId: string;
  platform: SocialPlatform;
  comments: readonly CommentSignalComment[];
  window: { from: string; to: string };
  /** Computation time recorded on the signal. */
  now: string;
  /** Minimum grounded comments required before a score is emitted. Defaults to 10. */
  minSampleSize?: number | undefined;
  /**
   * Overrides the deterministic signal id. By default the id derives from
   * subject, platform, signal type, version and window, exactly like post signals.
   */
  createId?: ((identity: SocialSignalIdentity) => string) | undefined;
}

interface GroundedComment {
  id: string;
  text: string;
  evidenceId: string;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function parseTimestamp(value: string): number | undefined {
  if (typeof value !== 'string' || value.length === 0) {
    return undefined;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : undefined;
}

function requireTimestamp(value: string, label: string): number {
  const timestamp = parseTimestamp(value);
  if (timestamp === undefined) {
    throw new TypeError(`${label} must be an ISO-8601 timestamp`);
  }
  return timestamp;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.max(1, Math.floor(value));
}

/** Drops comments without an evidence id and duplicate comment ids. */
function groundedComments(comments: readonly CommentSignalComment[]): GroundedComment[] {
  const seen = new Set<string>();
  const result: GroundedComment[] = [];

  for (const comment of comments) {
    const id = comment.id.trim();
    const evidenceId = comment.evidenceId?.trim();
    if (id.length === 0 || evidenceId === undefined || evidenceId.length === 0) {
      continue;
    }
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push({ id, text: comment.text, evidenceId });
  }

  return result;
}

function confidenceFor(groundedCount: number, negativeThemeCount: number): number {
  const sampleFactor = Math.min(1, groundedCount / FULL_CONFIDENCE_SAMPLE);
  const themeFactor = Math.min(1, negativeThemeCount / FULL_CONFIDENCE_THEMES);
  return round(Math.max(0, Math.min(1, sampleFactor * themeFactor)), 3);
}

/**
 * Computes at most one `pain_point` signal per subject and platform.
 *
 * - Only comments with an evidence id are considered.
 * - Themes must repeat in at least two comments and read as negative.
 * - Score is the percentage of grounded comments supporting those themes,
 *   absent until `minSampleSize` grounded comments are available.
 * - Returns `[]` when no repeated negative theme exists.
 */
export function computeCommentSignals(input: CommentSignalInput): SocialSignal[] {
  const subjectId = input.subjectId.trim();
  if (subjectId.length === 0) {
    throw new TypeError('subjectId must be a non-empty string');
  }

  const windowFromTimestamp = requireTimestamp(input.window.from, 'window.from');
  const windowToTimestamp = requireTimestamp(input.window.to, 'window.to');
  if (windowFromTimestamp > windowToTimestamp) {
    throw new TypeError('window.from must not be after window.to');
  }
  requireTimestamp(input.now, 'now');

  const minSampleSize = positiveInteger(input.minSampleSize, DEFAULT_MIN_COMMENT_SIGNAL_SAMPLE);
  const grounded = groundedComments(input.comments);
  if (grounded.length === 0) {
    return [];
  }

  const themes = extractReviewThemes(
    grounded.map((comment) => ({
      id: comment.id,
      content: comment.text,
      evidenceId: comment.evidenceId,
    })),
    {
      minCount: 2,
      // The extractor ranks themes by frequency and caps the result at 20 by
      // default. A real but low-frequency pain point would then be crowded out
      // by frequent praise, so keep every repeated theme before filtering.
      maxThemes: MAX_COMMENT_THEMES,
    },
  );
  const negativeThemes = themes.filter((theme) => theme.sentiment === 'negative');
  if (negativeThemes.length === 0) {
    return [];
  }

  const supportingEvidenceIds = new Set<string>();
  for (const theme of negativeThemes) {
    for (const evidenceId of theme.evidenceIds) {
      supportingEvidenceIds.add(evidenceId);
    }
  }

  // Assumes one evidence id per grounded comment; shared evidence ids make the
  // numerator smaller than the number of supporting comments.
  const supportingCommentCount = grounded.filter((comment) =>
    supportingEvidenceIds.has(comment.evidenceId),
  ).length;

  const identity: SocialSignalIdentity = {
    subjectType: input.subjectType,
    subjectId,
    platform: input.platform,
    signalType: 'pain_point',
    version: SOCIAL_SIGNAL_VERSION,
    window: { from: input.window.from, to: input.window.to },
  };
  const createId = input.createId ?? createSocialSignalId;
  const score =
    grounded.length >= minSampleSize
      ? round((supportingCommentCount / grounded.length) * 100, 1)
      : undefined;

  return [
    {
      id: createId(identity),
      subjectType: input.subjectType,
      subjectId,
      platform: input.platform,
      signalType: 'pain_point',
      ...(score === undefined ? {} : { score }),
      confidence: confidenceFor(grounded.length, negativeThemes.length),
      sampleSize: grounded.length,
      window: { from: input.window.from, to: input.window.to },
      evidenceIds: [...supportingEvidenceIds].sort(),
      methodology: COMMENT_PAIN_POINT_METHODOLOGY,
      version: SOCIAL_SIGNAL_VERSION,
      computedAt: input.now,
    },
  ];
}
