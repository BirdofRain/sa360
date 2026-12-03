/**
 * Apply a confirmed source's Lead Type as the lead's niche.
 *
 * The client's profile niche list is not read. An exact routing rule that
 * already won is not overwritten: callers pass allowStamp only when the
 * confirmed source association is the authority, or when routing did not run.
 * A trusted payload niche that disagrees is left in place and marked conflict.
 * Funnel-name and route-key niches are untrusted and yield to the source.
 */

import {
  campaignLeadTypeLabel,
  campaignLeadTypeNiche,
  isCampaignLeadTypeKey,
  type CampaignLeadTypeKey,
} from "@sa360/shared";

import { normalizeCatalogNicheKey } from "../client-campaign-shadow/niche-classification.js";

export type SourceAssociationNicheStatus = "resolved" | "agreement" | "conflict" | "unclassified";

export type SourceAssociationNicheRecord = {
  status: SourceAssociationNicheStatus;
  leadTypeKey: string | null;
  leadTypeLabel: string | null;
  campaignNicheKey: string | null;
  inventoryNicheKey: string | null;
  previousNicheKey: string | null;
  reasonCodes: string[];
};

const TRUSTED_RESOLUTION_SOURCES = new Set(["niche_key", "niche", "structured_metadata"]);
const UNTRUSTED_RESOLUTION_SOURCES = new Set(["funnel_form_name", "trusted_route_key"]);

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function trim(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function sameClassification(previous: string, leadTypeKey: CampaignLeadTypeKey): boolean {
  const niche = campaignLeadTypeNiche(leadTypeKey);
  const folded = previous.trim().toLowerCase();
  if (folded === niche.inventoryNicheKey) return true;
  if (previous.trim().toUpperCase() === niche.campaignNicheKey) return true;
  return normalizeCatalogNicheKey(previous) === niche.campaignNicheKey;
}

function blank(previousNicheKey: string | null): SourceAssociationNicheRecord {
  return {
    status: "unclassified",
    leadTypeKey: null,
    leadTypeLabel: null,
    campaignNicheKey: null,
    inventoryNicheKey: null,
    previousNicheKey,
    reasonCodes: [],
  };
}

export function applyConfirmedSourceLeadTypeNiche(input: {
  normalized: Record<string, unknown>;
  leadTypeKey: string | null | undefined;
  payloadResolutionSource?: string | null;
  allowStamp: boolean;
}): SourceAssociationNicheRecord {
  const routing = asRecord(input.normalized.routing) ?? {};
  input.normalized.routing = routing;
  const previous = trim(routing.niche_key);
  if (!input.allowStamp || !input.leadTypeKey || !isCampaignLeadTypeKey(input.leadTypeKey)) {
    return blank(previous);
  }

  const niche = campaignLeadTypeNiche(input.leadTypeKey);
  const leadTypeLabel = campaignLeadTypeLabel(input.leadTypeKey);
  const base = {
    leadTypeKey: input.leadTypeKey,
    leadTypeLabel,
    campaignNicheKey: niche.campaignNicheKey,
    inventoryNicheKey: niche.inventoryNicheKey,
    previousNicheKey: previous,
  };

  if (previous && sameClassification(previous, input.leadTypeKey)) {
    const record: SourceAssociationNicheRecord = {
      ...base,
      status: "agreement",
      reasonCodes: [],
    };
    // An agreeing label already stored stays. A blank label takes the canonical one.
    if (!trim(routing.niche_label)) routing.niche_label = niche.nicheLabel;
    routing.source_association_niche = record;
    return record;
  }

  if (previous && !sameClassification(previous, input.leadTypeKey)) {
    const source = input.payloadResolutionSource ?? "";
    const trusted = TRUSTED_RESOLUTION_SOURCES.has(source);
    const untrusted = UNTRUSTED_RESOLUTION_SOURCES.has(source);
    if (!untrusted || trusted) {
      const record: SourceAssociationNicheRecord = {
        ...base,
        status: "conflict",
        reasonCodes: ["niche_classification_conflict"],
      };
      routing.source_association_niche = record;
      return record;
    }
  }

  routing.niche_key = niche.inventoryNicheKey;
  // The winning key replaces an untrusted label too. A leftover "Veteran" label
  // must not stay beside mortgage_protection or vet_mortgage.
  routing.niche_label = niche.nicheLabel;
  const record: SourceAssociationNicheRecord = {
    ...base,
    status: "resolved",
    reasonCodes: [],
  };
  routing.source_association_niche = record;
  return record;
}
