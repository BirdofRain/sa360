import { usZipPrefixToStateCode, type CampaignLeadTypeKey, type CanonicalUsStateCode } from "@sa360/shared";

import type { GeoAvailabilityProvider } from "./geo-availability.types.js";

/**
 * SYNTHETIC availability for the local proof of concept. The state list below
 * is invented for demonstration. It is not real licensing, demand, or coverage,
 * and it must never be presented as such.
 */
export const SYNTHETIC_GEO_SOURCE = "synthetic_fixture_v1";

export const SYNTHETIC_AVAILABLE_STATES: readonly CanonicalUsStateCode[] = [
  "AL",
  "AR",
  "AZ",
  "FL",
  "GA",
  "IL",
  "IN",
  "KY",
  "MO",
  "NC",
  "OH",
  "OK",
  "SC",
  "TN",
  "TX",
  "VA",
];

/** ZIPs the prefix table cannot place, or that the demo pins explicitly. */
const FIXTURE_ZIPS: Readonly<Record<string, { state: CanonicalUsStateCode; city: string }>> = {
  "30301": { state: "GA", city: "Atlanta" },
  "75201": { state: "TX", city: "Dallas" },
  "43215": { state: "OH", city: "Columbus" },
  "10001": { state: "NY", city: "New York" },
  "90001": { state: "CA", city: "Los Angeles" },
};

export type SyntheticGeoOptions = {
  availableStates?: readonly CanonicalUsStateCode[];
  now?: () => Date;
};

export class SyntheticGeoAvailabilityProvider implements GeoAvailabilityProvider {
  private readonly available: ReadonlySet<CanonicalUsStateCode>;
  private readonly now: () => Date;

  constructor(options: SyntheticGeoOptions = {}) {
    this.available = new Set(options.availableStates ?? SYNTHETIC_AVAILABLE_STATES);
    this.now = options.now ?? (() => new Date());
  }

  async resolveZip(zip5: string) {
    const fixture = FIXTURE_ZIPS[zip5];
    if (fixture) return { zip5, state: fixture.state, city: fixture.city };
    const state = usZipPrefixToStateCode(zip5);
    return state ? { zip5, state } : null;
  }

  async checkAvailability(input: { leadTypeKey: CampaignLeadTypeKey; zip5: string; state: CanonicalUsStateCode }) {
    const available = this.available.has(input.state);
    return {
      available,
      ...(available ? {} : { reasonKey: "state_not_offered" }),
      source: SYNTHETIC_GEO_SOURCE,
      evaluatedAt: this.now().toISOString(),
    };
  }
}
