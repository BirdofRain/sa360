import {
  normalizeSourceFieldKey,
  resolveCanonicalAttributeKey,
  type CanonicalSourceAttributeKey,
} from "../source-intake/source-field-alias.registry.js";
import { parseSourceAttributeFieldMapJson } from "../source-intake/source-enrichment.service.js";
import type { SourceAttributeFieldMappingEntry } from "../source-intake/source-enrichment.types.js";
import type { GhlDiscoveredCustomField } from "./ghl-config-discovery.types.js";

/** Survey answers that can be assigned to a location's contact fields. */
const SURVEY_KEYS = new Set<CanonicalSourceAttributeKey>([
  "military_status",
  "branch_of_service",
  "sex",
  "marital_status",
  "desired_coverage",
  "primary_reason",
  "beneficiary",
  "date_of_birth",
  "age",
  "best_time_to_call",
  "applied_for_other_insurance",
  "disability_rating",
  "rig_type",
  "company_or_independent",
  "healthcare_profession",
  "primary_concern",
  "homeowner",
  "house_type",
]);

/** Fill open mappings from verified contact fields and preserve saved entries as stored. */
function discoverSourceFieldAssignments(
  fields: readonly GhlDiscoveredCustomField[],
  saved: unknown
): Record<string, SourceAttributeFieldMappingEntry> {
  const entries = parseSourceAttributeFieldMapJson(saved);
  const reserved = new Set(Object.values(entries).map((entry) => entry.ghlFieldKey.toLowerCase()));
  const candidates = new Map<CanonicalSourceAttributeKey, GhlDiscoveredCustomField[]>();
  const claims = new Map<string, Set<CanonicalSourceAttributeKey>>();

  for (const field of fields) {
    const labels = [field.fieldKey, field.key, field.name].filter((label): label is string => Boolean(label?.trim()));
    if (!field.id.trim() || labels.some((label) => /^opportunity\./i.test(label))) continue;

    const keys = new Set(labels
      .map((label) => normalizeSourceFieldKey(label.replace(/^contact\./i, "")).replace(/^vet_/, ""))
      .map((label) => label === "desired_coverage_range" ? "desired_coverage" : label)
      .map((label) => resolveCanonicalAttributeKey(label))
      .filter((key): key is CanonicalSourceAttributeKey => key !== null && SURVEY_KEYS.has(key)));
    if (keys.size !== 1) continue;
    const key = [...keys][0]!;
    const id = field.id.trim();
    const owners = claims.get(id) ?? new Set<CanonicalSourceAttributeKey>();
    owners.add(key);
    claims.set(id, owners);
    const matches = candidates.get(key) ?? [];
    matches.push(field);
    candidates.set(key, matches);
  }

  const assignments: Record<string, SourceAttributeFieldMappingEntry> = {};
  for (const [key, matches] of candidates) {
    if (Object.hasOwn(entries, key)) continue;
    const [field] = matches;
    if (!field || matches.some((match) => match.id.trim() !== field.id.trim())) continue;
    if (claims.get(field.id.trim())?.size !== 1) continue;
    const targetKeys = [field.id, field.key, field.fieldKey]
      .filter((value): value is string => Boolean(value))
      .map((value) => value.trim().toLowerCase());
    if (targetKeys.some((value) => reserved.has(value))) continue;
    assignments[key] = { ghlFieldKey: field.id.trim(), requirement: "optional" };
  }
  return assignments;
}

export function mergeDiscoveredSourceFieldAssignments(
  fields: readonly GhlDiscoveredCustomField[],
  saved: unknown
): Record<string, unknown> | undefined {
  const assignments = discoverSourceFieldAssignments(fields, saved);
  if (Object.keys(assignments).length === 0) return undefined;
  const stored = saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  return { ...stored, ...assignments };
}
