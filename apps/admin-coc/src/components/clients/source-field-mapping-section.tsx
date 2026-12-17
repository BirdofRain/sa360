"use client";

import { useState, useTransition } from "react";
import { saveClientGhlConfigAction } from "@/app/actions/ghl-config";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { CANONICAL_SURVEY_ATTRIBUTES, resolveSavedFieldIds } from "@/lib/clients/onboarding/ghl-field-coverage";
import {
  VET_REVIEW_KEYS,
  duplicateTargets,
  reviewSavedMappings,
  savedMappingEntries,
} from "@/lib/clients/onboarding/ghl-vet-setup-display";
import type { ClientGhlDestination } from "@/lib/clients/types";
import type { GhlDiscoveredCustomField } from "@/lib/ghl-config/types";

const CANONICAL_ATTRIBUTES = CANONICAL_SURVEY_ATTRIBUTES;

type FieldRequirement = "optional" | "automation_required" | "delivery_required" | "ignored";

type MappingEntry = {
  ghlFieldKey: string;
  requirement: FieldRequirement;
};

function parseMap(raw: unknown): Record<string, MappingEntry> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, MappingEntry> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && value.trim()) {
      out[key] = { ghlFieldKey: value.trim(), requirement: "optional" };
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      const ghlFieldKey = typeof v.ghlFieldKey === "string" ? v.ghlFieldKey.trim() : "";
      if (!ghlFieldKey) continue;
      const req = v.requirement;
      out[key] = {
        ghlFieldKey,
        requirement:
          req === "automation_required" || req === "delivery_required" || req === "ignored" ? req : "optional",
      };
    }
  }
  return out;
}

export function SourceFieldMappingSection({
  clientAccountId,
  locationId,
  ghlDestination,
  discoveredCustomFields,
  onSaved,
}: {
  clientAccountId: string;
  locationId: string;
  ghlDestination: ClientGhlDestination | null;
  discoveredCustomFields: GhlDiscoveredCustomField[];
  onSaved?: (dest: ClientGhlDestination) => void;
}) {
  const [map, setMap] = useState<Record<string, MappingEntry>>(() =>
    parseMap(ghlDestination?.sourceAttributeFieldMapJson)
  );
  const [message, setMessage] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const review = reviewSavedMappings({
    entries: savedMappingEntries(map),
    keys: VET_REVIEW_KEYS,
    fields: discoveredCustomFields,
    discoveryLoaded: discoveredCustomFields.length > 0,
  });
  const duplicates = duplicateTargets({
    entries: savedMappingEntries(map),
    fields: discoveredCustomFields,
  });
  const fieldOptions = discoveredCustomFields.map((field) => ({
    key: field.id,
    label: field.name,
  }));
  const resolvedIds = resolveSavedFieldIds(
    Object.fromEntries(Object.entries(map).map(([key, entry]) => [key, entry.ghlFieldKey])),
    discoveredCustomFields
  );
  const fieldIds = new Set(fieldOptions.map((field) => field.key));
  const canonicalAttributes = [...new Set([...CANONICAL_ATTRIBUTES, ...Object.keys(map)])];

  function updateRow(canonical: string, patch: Partial<MappingEntry>) {
    setMap((prev) => ({
      ...prev,
      [canonical]: {
        ghlFieldKey: prev[canonical]?.ghlFieldKey ?? "",
        requirement: prev[canonical]?.requirement ?? "optional",
        ...patch,
      },
    }));
  }

  function save() {
    setMessage(null);
    startTransition(async () => {
      const sourceAttributeFieldMapJson: Record<string, MappingEntry> = {};
      for (const [k, v] of Object.entries(map)) {
        if (v.ghlFieldKey.trim()) sourceAttributeFieldMapJson[k] = v;
      }
      const res = await saveClientGhlConfigAction(clientAccountId, {
        locationId,
        sourceAttributeFieldMapJson,
      });
      if (!res.ok) {
        setMessage("error" in res ? (res.error ?? "Save failed.") : "Save failed.");
        return;
      }
      if (!res.ghlDestination) {
        setMessage("Save failed — no destination returned.");
        return;
      }
      setMessage("Source field mappings saved.");
      onSaved?.(res.ghlDestination);
    });
  }

  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="space-y-1 text-xs" data-testid="source-mapping-review">
        {review.filter((row) => row.savedId && !fieldIds.has(resolvedIds[row.key] ?? "")).map((row) => (
          <p key={row.key}>{row.key.replaceAll("_", " ")} needs a new destination field.</p>
        ))}
        {duplicates.map((duplicate) => (
          <p key={duplicate.fieldId}>
            Duplicate target {duplicate.fieldName ?? duplicate.fieldId}: {duplicate.keys.join(", ")}
          </p>
        ))}
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Canonical attribute</TableHead>
            <TableHead>Destination GHL field</TableHead>
            <TableHead>Requirement</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {canonicalAttributes.map((canonical) => {
            const row = map[canonical] ?? { ghlFieldKey: "", requirement: "optional" as const };
            const target = resolvedIds[canonical] ?? "";
            return (
              <TableRow key={canonical}>
                <TableCell className="font-mono text-xs">{canonical}</TableCell>
                <TableCell>
                  <select
                    aria-label={`Destination field for ${canonical.replaceAll("_", " ")}`}
                    className="h-8 w-full rounded-md border bg-background px-2 text-xs"
                    value={target}
                    onChange={(e) => updateRow(canonical, { ghlFieldKey: e.target.value })}
                  >
                    <option value="">Unmapped</option>
                    {target && !fieldIds.has(target) ? <option value={target}>Saved field unavailable</option> : null}
                    {fieldOptions.map((field) => (
                      <option key={field.key} value={field.key}>{field.label}</option>
                    ))}
                  </select>
                </TableCell>
                <TableCell>
                  <select
                    aria-label={`Requirement for ${canonical.replaceAll("_", " ")}`}
                    className="h-8 w-full rounded-md border bg-background px-2 text-xs"
                    value={row.requirement}
                    onChange={(e) =>
                      updateRow(canonical, { requirement: e.target.value as FieldRequirement })
                    }
                  >
                    <option value="optional">Optional</option>
                    <option value="delivery_required">Required for delivery</option>
                    <option value="automation_required">Require for AI</option>
                    <option value="ignored">Ignore</option>
                  </select>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div className="flex items-center gap-2">
        <Button size="sm" disabled={pending} onClick={save}>
          Save source mappings
        </Button>
        {message ? <p className="text-xs text-muted-foreground">{message}</p> : null}
      </div>
    </div>
  );
}
