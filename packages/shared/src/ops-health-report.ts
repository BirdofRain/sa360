/**
 * Human-readable rendering of a stored snapshot envelope.
 *
 * Pure: the same input always yields the same text, and every line is derived
 * from fields already in the sanitized snapshot, so the report cannot contain
 * anything the JSON does not. A stable JSON document (the envelope) is the
 * machine format; this is the reading format for the same data.
 */

import type { HealthComponent, SnapshotEnvelope } from "./ops-health-snapshot.js";

export const OPS_HEALTH_REPORT_FORMAT_VERSION = "1";

const STATUS_ORDER: Record<string, number> = { CRITICAL: 0, WARNING: 1, UNVERIFIED: 2, VERIFIED_HEALTHY: 3, NOT_APPLICABLE: 4 };

const cell = (value: string | number | null | undefined): string =>
  String(value ?? "").replace(/\|/g, "/").replace(/[\r\n]+/g, " ");

function evidenceText(component: HealthComponent): string {
  const first = component.evidence[0];
  if (!first || first.observedAt === null) return "none";
  return first.ageSeconds === null ? first.source : `${first.source}, ${first.ageSeconds}s old`;
}

export function renderHealthReport(envelope: SnapshotEnvelope): string {
  const lines: string[] = [];
  const { freshness, snapshot } = envelope;
  lines.push("# SA360 operational health report", "");

  if (!snapshot) {
    lines.push(
      `Status: UNVERIFIED. No snapshot is available (${freshness.state}).`,
      "",
      `Last successful collection: ${freshness.lastSuccessfulCollectionAt ?? "never recorded"}`,
      `Last attempted collection: ${freshness.lastAttemptedCollectionAt ?? "never recorded"} (${freshness.lastAttemptOutcome ?? "no outcome"})`,
      `Collection enabled: ${freshness.collectionEnabled ? "yes" : "no"}`
    );
    return `${lines.join("\n")}\n`;
  }

  if (freshness.servedAs === "historical_expired") {
    lines.push(
      "> HISTORICAL, NOT CURRENT. This snapshot is past its validity window. Every status below is demoted to UNVERIFIED (stale).",
      ""
    );
  }
  lines.push(
    `Overall: **${snapshot.overall.status}**${snapshot.partial ? " (partial: at least one collector failed)" : ""}`,
    "",
    `- Snapshot: ${snapshot.snapshotId}`,
    `- Generated: ${snapshot.generatedAt}`,
    `- Valid until: ${snapshot.validUntil}`,
    `- Environment: ${snapshot.environment}`,
    `- Windows: ${snapshot.windows?.primary?.key ?? "unknown"} and ${snapshot.windows?.short?.key ?? "unknown"}`,
    `- Last successful collection: ${freshness.lastSuccessfulCollectionAt ?? "never recorded"}`,
    `- Last attempted collection: ${freshness.lastAttemptedCollectionAt ?? "never recorded"} (${freshness.lastAttemptOutcome ?? "no outcome"})`,
    `- Critical: ${snapshot.overall.criticalCount}, warning: ${snapshot.overall.warningCount}, unverified: ${snapshot.overall.unverifiedCount}`,
    ""
  );

  const sorted = [...snapshot.components].sort(
    (a, b) => (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9) || a.id.localeCompare(b.id)
  );
  lines.push("## Components", "", "| Component | Status | Required | Reason | Evidence |", "| --- | --- | --- | --- | --- |");
  for (const component of sorted) {
    lines.push(
      `| ${cell(component.label)} | ${component.status}${component.unverifiedReason ? ` (${component.unverifiedReason})` : ""} | ${component.required ? "yes" : "no"} | ${cell(component.reason)} | ${cell(evidenceText(component))} |`
    );
  }
  lines.push("");

  const unverified = sorted.filter((component) => component.status === "UNVERIFIED");
  lines.push("## What could not be verified", "");
  if (unverified.length === 0) lines.push("Nothing in this snapshot is unverified.");
  else for (const component of unverified) lines.push(`- ${cell(component.label)}: ${cell(component.unverifiedReason)} / ${cell(component.reason)}`);
  lines.push("");

  lines.push("## Counting rules", "", `- ${snapshot.intake?.countingNote ?? "Counts are what SA360 received. Source and canonical lead counts are never summed."}`, "- A completed drain is drain execution, not customer delivery.");
  const statements = snapshot.coverage?.statements ?? [];
  if (statements.length > 0) {
    lines.push("", "## Coverage", "");
    for (const statement of statements) lines.push(`- ${cell(statement)}`);
  }
  return `${lines.join("\n")}\n`;
}
