import type { CampaignLeadTypeKey, CanonicalUsStateCode } from "@sa360/shared";

/**
 * Consumer-side geographic availability (Phase 0 section 6.8).
 *
 * The result of `checkAvailability` is private to the engine. It decides
 * whether the visitor is shown the "not available" outcome. It is never
 * returned to the browser as a coverage list, and it never reads attribution,
 * IP address, user agent, or referrer.
 */
export interface GeoAvailabilityProvider {
  resolveZip(zip5: string): Promise<{ zip5: string; state: CanonicalUsStateCode; city?: string } | null>;
  checkAvailability(input: {
    leadTypeKey: CampaignLeadTypeKey;
    zip5: string;
    state: CanonicalUsStateCode;
  }): Promise<{ available: boolean; reasonKey?: string; source: string; evaluatedAt: string }>;
}
