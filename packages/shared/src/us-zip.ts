import { type CanonicalUsStateCode } from "./us-state.js";

/**
 * US ZIP format helpers and a coarse ZIP3 → state prefix table.
 *
 * Format and prefix lookup only. Whether a ZIP is serviceable for a given
 * product is NOT decided here. That result stays server-side in the funnel
 * engine (docs/architecture/dynamic-funnel-engine-phase-0.md section 6.8).
 *
 * The prefix table is a best-effort USPS ZIP3 range map. It is not
 * authoritative for border ZIPs, so callers that need accuracy must use a real
 * ZIP database. It never resolves military, territory, or reserved prefixes.
 */

const ZIP5_PATTERN = /^\d{5}$/;
const ZIP5_PLUS4_PATTERN = /^(\d{5})-\d{4}$/;

export const US_ZIP5_LENGTH = 5;

export function isUsZip5(value: unknown): value is string {
  return typeof value === "string" && ZIP5_PATTERN.test(value);
}

/**
 * Accepts `12345` or `12345-6789` (surrounding whitespace allowed) and returns
 * the five-digit ZIP, or `null` for anything else. Never throws.
 */
export function normalizeUsZip5(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 32) return null;
  const trimmed = input.trim();
  if (ZIP5_PATTERN.test(trimmed)) return trimmed;
  const plus4 = ZIP5_PLUS4_PATTERN.exec(trimmed);
  return plus4 ? plus4[1]! : null;
}

type ZipPrefixRange = readonly [low: number, high: number, state: CanonicalUsStateCode];

const ZIP3_RANGES: readonly ZipPrefixRange[] = [
  [5, 5, "NY"],
  [10, 27, "MA"],
  [28, 29, "RI"],
  [30, 38, "NH"],
  [39, 49, "ME"],
  [50, 54, "VT"],
  [55, 55, "MA"],
  [56, 59, "VT"],
  [60, 69, "CT"],
  [70, 89, "NJ"],
  [100, 149, "NY"],
  [150, 196, "PA"],
  [197, 199, "DE"],
  [200, 200, "DC"],
  [201, 201, "VA"],
  [202, 205, "DC"],
  [206, 212, "MD"],
  [214, 219, "MD"],
  [220, 246, "VA"],
  [247, 268, "WV"],
  [270, 289, "NC"],
  [290, 299, "SC"],
  [300, 319, "GA"],
  [320, 339, "FL"],
  [341, 342, "FL"],
  [344, 344, "FL"],
  [346, 347, "FL"],
  [349, 349, "FL"],
  [350, 352, "AL"],
  [354, 369, "AL"],
  [370, 385, "TN"],
  [386, 397, "MS"],
  [398, 399, "GA"],
  [400, 418, "KY"],
  [420, 427, "KY"],
  [430, 459, "OH"],
  [460, 479, "IN"],
  [480, 499, "MI"],
  [500, 516, "IA"],
  [520, 528, "IA"],
  [530, 532, "WI"],
  [534, 535, "WI"],
  [537, 539, "WI"],
  [540, 549, "WI"],
  [550, 551, "MN"],
  [553, 567, "MN"],
  [569, 569, "DC"],
  [570, 577, "SD"],
  [580, 588, "ND"],
  [590, 599, "MT"],
  [600, 620, "IL"],
  [622, 629, "IL"],
  [630, 631, "MO"],
  [633, 641, "MO"],
  [644, 658, "MO"],
  [660, 662, "KS"],
  [664, 679, "KS"],
  [680, 681, "NE"],
  [683, 693, "NE"],
  [700, 701, "LA"],
  [703, 708, "LA"],
  [710, 714, "LA"],
  [716, 729, "AR"],
  [730, 731, "OK"],
  [734, 741, "OK"],
  [743, 749, "OK"],
  [750, 799, "TX"],
  [800, 816, "CO"],
  [820, 831, "WY"],
  [832, 838, "ID"],
  [840, 847, "UT"],
  [850, 853, "AZ"],
  [855, 857, "AZ"],
  [859, 860, "AZ"],
  [863, 865, "AZ"],
  [870, 871, "NM"],
  [873, 884, "NM"],
  [885, 885, "TX"],
  [889, 891, "NV"],
  [893, 895, "NV"],
  [897, 898, "NV"],
  [900, 908, "CA"],
  [910, 928, "CA"],
  [930, 961, "CA"],
  [967, 968, "HI"],
  [970, 979, "OR"],
  [980, 986, "WA"],
  [988, 994, "WA"],
  [995, 999, "AK"],
];

/**
 * State for the first three digits of a ZIP, or `null` when the prefix is
 * unassigned, military, or a territory. Accepts only a valid five-digit ZIP.
 */
export function usZipPrefixToStateCode(zip5: string): CanonicalUsStateCode | null {
  if (!isUsZip5(zip5)) return null;
  const prefix = Number.parseInt(zip5.slice(0, 3), 10);
  for (const [low, high, state] of ZIP3_RANGES) {
    if (prefix >= low && prefix <= high) return state;
  }
  return null;
}
