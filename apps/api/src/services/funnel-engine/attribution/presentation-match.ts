import type { FunnelAttribution } from "./attribution-capture.js";
import type {
  FunnelConfig,
  PresentationCopyConfig,
  PresentationVariantConfig,
} from "../config/funnel-config.schema.js";
import { RESERVED_VARIANT_KEY } from "../config/funnel-config.schema.js";

/**
 * Campaign-specific presentation (Phase 0 section 6.6).
 *
 * Match precedence: ad_id, then adset_id, then campaign_id, then utm_campaign.
 * A variant with several match keys needs all of them to equal the visitor's
 * retained values and is ranked by its most specific key. Ties go to the first
 * variant in config order. No match yields the default presentation.
 *
 * A variant can only replace `PresentationCopy` fields. It cannot touch steps,
 * options, consent, or disqualification, and that is enforced by the strict
 * config schema, not by this function.
 */

const PRECEDENCE = ["ad_id", "adset_id", "campaign_id", "utm_campaign"] as const;
type MatchKey = (typeof PRECEDENCE)[number];

function specificity(variant: PresentationVariantConfig): number {
  let best: number = PRECEDENCE.length;
  PRECEDENCE.forEach((key, index) => {
    if (variant.match[key] !== undefined && index < best) best = index;
  });
  return best;
}

function variantMatches(variant: PresentationVariantConfig, attribution: FunnelAttribution): boolean {
  let hasKey = false;
  for (const key of PRECEDENCE) {
    const expected = variant.match[key as MatchKey];
    if (expected === undefined) continue;
    hasKey = true;
    if (attribution[key] !== expected) return false;
  }
  return hasKey;
}

export function matchPresentationVariant(
  variants: readonly PresentationVariantConfig[],
  attribution: FunnelAttribution
): PresentationVariantConfig | null {
  let winner: PresentationVariantConfig | null = null;
  let winnerRank = Number.POSITIVE_INFINITY;
  for (const variant of variants) {
    if (!variantMatches(variant, attribution)) continue;
    const rank = specificity(variant);
    if (rank < winnerRank) {
      winner = variant;
      winnerRank = rank;
    }
  }
  return winner;
}

export function resolvePresentation(
  config: FunnelConfig,
  variantKey: string
): PresentationCopyConfig {
  const base = config.presentation.default;
  if (variantKey === RESERVED_VARIANT_KEY) return { ...base };
  const variant = config.presentation.variants.find((candidate) => candidate.variantKey === variantKey);
  if (!variant) return { ...base };
  return { ...base, ...stripUndefined(variant.copy) } as PresentationCopyConfig;
}

function stripUndefined<T extends Record<string, unknown>>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

export function selectPresentationVariantKey(
  config: FunnelConfig,
  attribution: FunnelAttribution
): string {
  return matchPresentationVariant(config.presentation.variants, attribution)?.variantKey ?? RESERVED_VARIANT_KEY;
}
