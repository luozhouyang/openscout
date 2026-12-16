import type { PlatformFeeRule } from '@openscout/contracts';

import {
  type FeeRuleConfidence,
  type TemuFeeProfile,
  feeRuleConfidence,
  feeRuleRequiresConfiguration,
} from './fee-rule.ts';
import { ETSY_FEE_RULES } from './rules/etsy.ts';
import { TEMU_FEE_RULES } from './rules/temu.ts';

/** Raised when no rule is effective for a platform/market/date combination. */
export class FeeRuleNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FeeRuleNotFoundError';
  }
}

export const DEFAULT_TEMU_FEE_PROFILE: TemuFeeProfile = 'fully-managed';

export interface ResolveFeeRuleOptions {
  /** Temu cooperation model. Ignored for other platforms. */
  profile?: TemuFeeProfile;
  /** Replace the built-in catalog, e.g. with verified rows from the database. */
  rules?: readonly PlatformFeeRule[];
}

/**
 * Resolution result that keeps the rule's provenance visible. `resolveFeeRule`
 * returns only the rule for API compatibility; use this helper when the caller
 * needs to know whether the rates are placeholders.
 */
export interface ResolvedFeeRule {
  rule: PlatformFeeRule;
  requiresConfiguration: boolean;
  confidence: FeeRuleConfidence | undefined;
}

const BUILT_IN_FEE_RULES: readonly PlatformFeeRule[] = [...ETSY_FEE_RULES, ...TEMU_FEE_RULES];

function normalizePlatform(platform: string): string {
  return platform.trim().toLowerCase();
}

function normalizeMarket(market: string): string {
  return market.trim().toUpperCase();
}

function isEffective(rule: PlatformFeeRule, atMs: number): boolean {
  const from = Date.parse(rule.effectiveFrom);
  if (!Number.isFinite(from) || from > atMs) {
    return false;
  }

  if (rule.effectiveTo === undefined) {
    return true;
  }

  const to = Date.parse(rule.effectiveTo);
  return Number.isFinite(to) && atMs < to;
}

/**
 * A configured DB row is typed as `PlatformFeeRule` and carries no `profile`.
 * Such rules are usable for any requested Temu profile; only rules that
 * explicitly declare a profile are filtered by it.
 */
function matchesProfile(rule: PlatformFeeRule, platform: string, profile: TemuFeeProfile): boolean {
  if (platform !== 'temu') {
    return true;
  }
  if (!('profile' in rule)) {
    return true;
  }

  return rule.profile === profile;
}

function selectFeeRule(
  platform: string,
  market: string,
  at: string,
  options: ResolveFeeRuleOptions,
): PlatformFeeRule {
  const normalizedPlatform = normalizePlatform(platform);
  const normalizedMarket = normalizeMarket(market);

  if (normalizedPlatform === '') {
    throw new FeeRuleNotFoundError('Fee rule platform must not be empty.');
  }
  if (normalizedMarket === '') {
    throw new FeeRuleNotFoundError(
      `Fee rule market must not be empty for platform "${normalizedPlatform}".`,
    );
  }

  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) {
    throw new FeeRuleNotFoundError(
      `Invalid fee-rule effective date "${at}" for platform "${normalizedPlatform}".`,
    );
  }

  const profile =
    normalizedPlatform === 'temu' ? (options.profile ?? DEFAULT_TEMU_FEE_PROFILE) : undefined;
  const catalog = options.rules ?? BUILT_IN_FEE_RULES;

  const candidates = catalog.filter((rule) => {
    if (normalizePlatform(rule.platform) !== normalizedPlatform) {
      return false;
    }
    if (normalizeMarket(rule.market) !== normalizedMarket) {
      return false;
    }
    if (!isEffective(rule, atMs)) {
      return false;
    }
    return profile === undefined || matchesProfile(rule, normalizedPlatform, profile);
  });

  if (candidates.length === 0) {
    const profileLabel = profile === undefined ? '' : ` (profile "${profile}")`;
    throw new FeeRuleNotFoundError(
      `No effective fee rule for platform "${normalizedPlatform}"${profileLabel}, ` +
        `market "${normalizedMarket}" at "${at}".`,
    );
  }

  candidates.sort((left, right) => {
    const byEffectiveFrom = Date.parse(right.effectiveFrom) - Date.parse(left.effectiveFrom);
    if (byEffectiveFrom !== 0) {
      return byEffectiveFrom;
    }

    const leftVerifiedAt = left.verifiedAt === undefined ? 0 : Date.parse(left.verifiedAt);
    const rightVerifiedAt = right.verifiedAt === undefined ? 0 : Date.parse(right.verifiedAt);
    return (
      (Number.isFinite(rightVerifiedAt) ? rightVerifiedAt : 0) -
      (Number.isFinite(leftVerifiedAt) ? leftVerifiedAt : 0)
    );
  });

  return candidates[0] as PlatformFeeRule;
}

/**
 * Picks the latest fee rule that applies to `platform`/`market` at `at` and
 * surfaces provenance flags (placeholder rates, confidence).
 *
 * Intervals are half-open: `effectiveFrom <= at < effectiveTo`.
 * Platform matching is exact, so an Etsy rule can never be returned for Temu.
 */
export function resolveFeeRuleWithDetails(
  platform: string,
  market: string,
  at: string,
  options: ResolveFeeRuleOptions = {},
): ResolvedFeeRule {
  const rule = selectFeeRule(platform, market, at, options);
  return {
    rule,
    requiresConfiguration: feeRuleRequiresConfiguration(rule),
    confidence: feeRuleConfidence(rule),
  };
}

/**
 * Picks the latest fee rule that applies to `platform`/`market` at `at`.
 * Intervals are half-open: `effectiveFrom <= at < effectiveTo`.
 *
 * Platform matching is exact, so an Etsy rule can never be returned for Temu.
 * Use `resolveFeeRuleWithDetails` when the `requiresConfiguration` flag matters.
 */
export function resolveFeeRule(
  platform: string,
  market: string,
  at: string,
  options: ResolveFeeRuleOptions = {},
): PlatformFeeRule {
  return resolveFeeRuleWithDetails(platform, market, at, options).rule;
}
