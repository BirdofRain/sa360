/**
 * Canonical funnel management contract for operator planning.
 *
 * contractVersion: funnel_management_v1
 *
 * This module plans copies and projects registry identity. It does not
 * persist a funnel, allocate a provider id, publish a route, or activate
 * lead delivery. Scheduling writes stay on lal_funnel_operator_settings_v1
 * (B01). Aged Vet Leads copy stays on landing_content_v1 (B02).
 */

export const FUNNEL_MANAGEMENT_CONTRACT_VERSION = "funnel_management_v1" as const;

export const FUNNEL_MANAGEMENT_CATALOG_FLAG = "SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED" as const;

/** Recommended future staff permission. Not a StaffPermissionKey and not granted here. */
export const FUNNEL_MANAGEMENT_PERMISSION_RECOMMENDATION = "marketing_operator" as const;

export const FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION = "lal_funnel_operator_settings_v1" as const;

export const LANDING_CONTENT_CONTRACT_VERSION = "landing_content_v1" as const;

export const AGED_VET_LANDING_PAGE_KEY = "aged-vet-leads" as const;

export const FUNNEL_SCHEDULING_URL_MAX_LENGTH = 2048;
export const FUNNEL_CTA_LABEL_MAX_LENGTH = 120;

const HEADLINE_MAX = 160;
const SUBHEADLINE_MAX = 280;

export const FUNNEL_DUPLICATION_FORBIDDEN = [
  "prospects",
  "analytics_events",
  "conversion_counts",
  "delivery_receipts",
  "routing_associations",
  "credentials",
  "provider_funnel_id",
  "public_route_identity",
  "lead_delivery_activation",
] as const;

export type FunnelDuplicationForbidden = (typeof FUNNEL_DUPLICATION_FORBIDDEN)[number];

export type FunnelHostingKind = "leadcapture_hosted" | "sa360_hosted" | "unmanaged_provider";

export type FunnelOperatorAction =
  | "list"
  | "create"
  | "duplicate"
  | "rename"
  | "configure_route"
  | "edit_content"
  | "change_scheduling_url"
  | "preview"
  | "publish"
  | "archive"
  | "view_performance";

export type FunnelCapabilityStatus = "available" | "held" | "delegated" | "unsupported";

export type FunnelCapability = {
  action: FunnelOperatorAction;
  status: FunnelCapabilityStatus;
  reasonCode: string;
  operatorText: string;
};

export type FunnelAssociationStatus = "unassociated" | "suggested" | "confirmed";

export type FunnelRegistryIdentity = {
  sourceFunnelId: string;
  provider: string;
  providerFunnelId: string | null;
  parentUrlKey: string | null;
  pageSlug: string | null;
  observedFunnelName: string | null;
  associationStatus: FunnelAssociationStatus;
  originClientAccountId: string | null;
};

export type FunnelPresentation = {
  headline?: string;
  subheadline?: string;
  ctaLabel?: string;
};

export type FunnelSchedulingDraft = {
  schedulingUrl: string;
  ctaEnabled: boolean;
  ctaLabel: string | null;
};

export type FunnelDuplicationInput = {
  sourceFunnelId: string;
  hosting: FunnelHostingKind;
  templateRef: string | null;
  contentRef: string | null;
  scheduling: {
    schedulingUrl: string | null;
    ctaEnabled: boolean;
    ctaLabel: string | null;
  } | null;
  presentation: FunnelPresentation | null;
  publicRoute: string | null;
  providerFunnelId: string | null;
  requestedPublicRoute: string;
  existingPublicRoutes: string[];
};

export type FunnelDuplicationPlan = {
  contractVersion: typeof FUNNEL_MANAGEMENT_CONTRACT_VERSION;
  executable: false;
  sourceFunnelId: string;
  hosting: FunnelHostingKind;
  lifecycle: "draft";
  publiclyAccessible: false;
  leadDeliveryActive: false;
  publishesAutomatically: false;
  providerFunnelId: null;
  publicRoute: string | null;
  copied: {
    templateRef: string | null;
    contentRef: string | null;
    schedulingDraft: FunnelSchedulingDraft | null;
    presentation: FunnelPresentation;
  };
  forbidden: readonly FunnelDuplicationForbidden[];
  blockers: string[];
};

export type FunnelManagementView = {
  contractVersion: typeof FUNNEL_MANAGEMENT_CONTRACT_VERSION;
  sourceFunnelId: string;
  hosting: FunnelHostingKind;
  displayName: string;
  publicRoute: string | null;
  providerFunnelId: string | null;
  pageSlug: string | null;
  associationStatus: FunnelAssociationStatus;
  originClientAccountId: string | null;
  lifecycle: "unmanaged_observed";
  publiclyManagedBySa360: false;
  attribution: {
    sourceFunnelId: string;
    parentUrlKey: string | null;
    providerFunnelId: string | null;
    providerPixelId: null;
    countsAvailable: false;
  };
  scheduling: {
    contractVersion: typeof FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION;
    persistence: "delegated_to_b01";
    appliedHere: false;
  };
  content: {
    contractVersion: typeof LANDING_CONTENT_CONTRACT_VERSION | null;
    pageKey: typeof AGED_VET_LANDING_PAGE_KEY | null;
    store: "b02_single_page" | "none";
  };
  capabilities: FunnelCapability[];
};

const TOKEN = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
const SA360_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/;
const UNSAFE_TEXT = /[<>&]|[\u0000-\u001F\u007F]|javascript:|data:|vbscript:|&#/i;

export function funnelManagementCatalogEnabled(flag: string | undefined | null): boolean {
  return flag === "true";
}

export function classifyFunnelHosting(provider: string): FunnelHostingKind {
  if (provider === "leadcapture_io") return "leadcapture_hosted";
  if (provider === "sa360_hosted") return "sa360_hosted";
  return "unmanaged_provider";
}

export function funnelManagementCapabilities(hosting: FunnelHostingKind): FunnelCapability[] {
  const list: FunnelCapability = {
    action: "list",
    status: "available",
    reasonCode: "registry_projection",
    operatorText: "Read-only registry projection. The catalog route stays off unless the flag is exactly true.",
  };
  const performance: FunnelCapability = {
    action: "view_performance",
    status: "delegated",
    reasonCode: "attribution_identity_only",
    operatorText:
      "Shows SourceFunnel id, public route, and provider id. Counts stay on source intake and the provider.",
  };
  const scheduling: FunnelCapability = {
    action: "change_scheduling_url",
    status: "delegated",
    reasonCode: "delegated_to_b01",
    operatorText: "Scheduling URL edits belong to lal_funnel_operator_settings_v1 once that draft is approved.",
  };
  if (hosting === "unmanaged_provider") {
    return [
      list,
      performance,
      held("create", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("duplicate", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("rename", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("configure_route", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("edit_content", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("change_scheduling_url", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("preview", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("publish", "hosting_not_manageable", "This provider is outside the marketing workspace."),
      held("archive", "hosting_not_manageable", "This provider is outside the marketing workspace."),
    ];
  }
  const providerHold =
    hosting === "leadcapture_hosted" ? "provider_provisioning_required" : "funnel_scoped_persistence_required";
  const providerText =
    hosting === "leadcapture_hosted"
      ? "LeadCapture writes stay off. A clone from the provider copies live delivery credentials."
      : "SA360-hosted content needs a store keyed by SourceFunnel.id. The Aged Vet document is not that store.";
  return [
    list,
    performance,
    scheduling,
    held("create", providerHold, providerText),
    held("duplicate", providerHold, providerText),
    held("rename", providerHold, providerText),
    held("configure_route", providerHold, providerText),
    held(
      "edit_content",
      hosting === "sa360_hosted" ? "b02_single_page_only" : providerHold,
      hosting === "sa360_hosted"
        ? "Aged Vet Leads copy is edited in the B02 landing editor. Other pages have no funnel-scoped store yet."
        : providerText
    ),
    held("preview", "draft_preview_only", "Desktop and mobile frames preview copied plain text. They do not publish."),
    held("publish", providerHold, providerText),
    held("archive", providerHold, providerText),
  ];
}

function held(action: FunnelOperatorAction, reasonCode: string, operatorText: string): FunnelCapability {
  return { action, status: "held", reasonCode, operatorText };
}

export function projectFunnelManagementView(row: FunnelRegistryIdentity): FunnelManagementView {
  const hosting = classifyFunnelHosting(row.provider);
  const parentUrlKey = emptyToNull(row.parentUrlKey);
  const providerFunnelId = emptyToNull(row.providerFunnelId);
  const pageSlug = emptyToNull(row.pageSlug);
  const observed = emptyToNull(row.observedFunnelName);
  const displaySource = observed || pageSlug || parentUrlKey || row.sourceFunnelId;
  const agedVet = hosting === "sa360_hosted" && pageSlug === AGED_VET_LANDING_PAGE_KEY;
  return {
    contractVersion: FUNNEL_MANAGEMENT_CONTRACT_VERSION,
    sourceFunnelId: row.sourceFunnelId,
    hosting,
    displayName: displaySource.slice(0, 200),
    publicRoute: parentUrlKey,
    providerFunnelId,
    pageSlug,
    associationStatus: row.associationStatus,
    originClientAccountId: emptyToNull(row.originClientAccountId),
    lifecycle: "unmanaged_observed",
    publiclyManagedBySa360: false,
    attribution: {
      sourceFunnelId: row.sourceFunnelId,
      parentUrlKey,
      providerFunnelId,
      providerPixelId: null,
      countsAvailable: false,
    },
    scheduling: {
      contractVersion: FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION,
      persistence: "delegated_to_b01",
      appliedHere: false,
    },
    content: agedVet
      ? {
          contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
          pageKey: AGED_VET_LANDING_PAGE_KEY,
          store: "b02_single_page",
        }
      : { contractVersion: null, pageKey: null, store: "none" },
    capabilities: funnelManagementCapabilities(hosting),
  };
}

export function planFunnelDuplication(input: FunnelDuplicationInput): FunnelDuplicationPlan {
  const blockers: string[] = [];
  const templateRef = safeToken(input.templateRef);
  const contentRef = safeToken(input.contentRef);
  if (input.templateRef && !templateRef) blockers.push("template_ref_rejected");
  if (input.contentRef && !contentRef) blockers.push("content_ref_rejected");

  const schedulingDraft = copyScheduling(input.scheduling, blockers);
  const presentation = copyPresentation(input.presentation, blockers);
  const publicRoute = resolveRequestedRoute(input, blockers);

  if (input.hosting === "leadcapture_hosted") blockers.push("provider_provisioning_required");
  else if (input.hosting === "sa360_hosted") blockers.push("funnel_scoped_persistence_required");
  else blockers.push("hosting_not_manageable");

  return {
    contractVersion: FUNNEL_MANAGEMENT_CONTRACT_VERSION,
    executable: false,
    sourceFunnelId: input.sourceFunnelId.trim(),
    hosting: input.hosting,
    lifecycle: "draft",
    publiclyAccessible: false,
    leadDeliveryActive: false,
    publishesAutomatically: false,
    providerFunnelId: null,
    publicRoute,
    copied: {
      templateRef,
      contentRef,
      schedulingDraft,
      presentation,
    },
    forbidden: FUNNEL_DUPLICATION_FORBIDDEN,
    blockers: unique(blockers),
  };
}

function copyScheduling(
  scheduling: FunnelDuplicationInput["scheduling"],
  blockers: string[]
): FunnelSchedulingDraft | null {
  if (!scheduling) return null;
  const url = scheduling.schedulingUrl?.trim() ?? "";
  if (!url) return null;
  const rejection = schedulingUrlRejection(url);
  if (rejection) {
    blockers.push(rejection);
    return null;
  }
  if (scheduling.ctaEnabled) {
    const label = plainText(scheduling.ctaLabel, FUNNEL_CTA_LABEL_MAX_LENGTH);
    if (!label) {
      blockers.push("scheduling_cta_incomplete");
      return { schedulingUrl: url, ctaEnabled: false, ctaLabel: null };
    }
    return { schedulingUrl: url, ctaEnabled: true, ctaLabel: label };
  }
  return { schedulingUrl: url, ctaEnabled: false, ctaLabel: null };
}

function copyPresentation(
  presentation: FunnelPresentation | null,
  blockers: string[]
): FunnelPresentation {
  if (!presentation) return {};
  const copied: FunnelPresentation = {};
  const headline = plainText(presentation.headline, HEADLINE_MAX);
  const subheadline = plainText(presentation.subheadline, SUBHEADLINE_MAX);
  const ctaLabel = plainText(presentation.ctaLabel, FUNNEL_CTA_LABEL_MAX_LENGTH);
  if (presentation.headline && !headline) blockers.push("presentation_field_rejected");
  if (presentation.subheadline && !subheadline) blockers.push("presentation_field_rejected");
  if (presentation.ctaLabel && !ctaLabel) blockers.push("presentation_field_rejected");
  if (headline) copied.headline = headline;
  if (subheadline) copied.subheadline = subheadline;
  if (ctaLabel) copied.ctaLabel = ctaLabel;
  return copied;
}

function resolveRequestedRoute(input: FunnelDuplicationInput, blockers: string[]): string | null {
  const requested = normalizeManagedPublicRoute(input.hosting, input.requestedPublicRoute);
  if (!requested.ok) {
    blockers.push(requested.reason);
    return null;
  }
  const source = input.publicRoute
    ? normalizeManagedPublicRoute(input.hosting, input.publicRoute)
    : null;
  if (source?.ok && source.publicRoute === requested.publicRoute) {
    blockers.push("same_as_source");
    return null;
  }
  const taken = new Set(
    input.existingPublicRoutes
      .map((route) => normalizeManagedPublicRoute(input.hosting, route))
      .flatMap((route) => (route.ok ? [route.publicRoute] : []))
  );
  if (taken.has(requested.publicRoute)) {
    blockers.push("not_unique");
    return null;
  }
  return requested.publicRoute;
}

export function normalizeManagedPublicRoute(
  hosting: FunnelHostingKind,
  raw: string
): { ok: true; publicRoute: string } | { ok: false; reason: string } {
  const value = raw.trim();
  if (!value) return { ok: false, reason: "route_empty" };
  if (/[<>]|[\u0000-\u001F\u007F]|javascript:|vbscript:/i.test(value) || value.includes("\\") || value.includes("..")) {
    return { ok: false, reason: "route_unsafe" };
  }
  if (hosting === "sa360_hosted") return normalizeSa360Route(value);
  if (hosting === "leadcapture_hosted") return normalizeLeadCaptureRoute(value);
  return { ok: false, reason: "route_unsupported" };
}

function normalizeSa360Route(
  value: string
): { ok: true; publicRoute: string } | { ok: false; reason: string } {
  if (value.includes("://") || value.includes("?")) return { ok: false, reason: "route_unsafe" };
  const match = /^\/f\/([a-z0-9][a-z0-9-]{1,62})$/.exec(value);
  if (!match || !SA360_SLUG.test(match[1])) return { ok: false, reason: "route_invalid" };
  return { ok: true, publicRoute: `/f/${match[1]}` };
}

function normalizeLeadCaptureRoute(
  value: string
): { ok: true; publicRoute: string } | { ok: false; reason: string } {
  if (value.startsWith("/")) return { ok: false, reason: "route_invalid" };
  const withScheme = /^[a-z0-9.-]+\/.+/i.test(value) && !value.includes("://") ? `https://${value}` : value;
  if (/^http:\/\//i.test(withScheme)) return { ok: false, reason: "route_unsafe" };
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return { ok: false, reason: "route_invalid" };
  }
  if (url.protocol !== "https:") return { ok: false, reason: "route_unsafe" };
  if (url.username || url.password) return { ok: false, reason: "route_unsafe" };
  if (url.search || url.hash) return { ok: false, reason: "route_unsafe" };
  const host = url.hostname.toLowerCase();
  if (!host.includes(".") || host === "localhost" || host.endsWith(".local")) {
    return { ok: false, reason: "route_invalid" };
  }
  let path = url.pathname;
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (path === "/" || path === "") return { ok: false, reason: "route_invalid" };
  return { ok: true, publicRoute: `${host}${path}` };
}

/**
 * Preflight for a scheduling URL copied into an unpublished draft.
 * Persisted scheduling URLs remain owned by B01's operator-settings contract.
 */
export function schedulingUrlRejection(url: string): string | null {
  const value = url.trim();
  if (!value || value.length > FUNNEL_SCHEDULING_URL_MAX_LENGTH) return "scheduling_url_rejected";
  if (/[<>]|[\u0000-\u001F\u007F]/.test(value)) return "scheduling_url_rejected";
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return "scheduling_url_rejected";
  }
  if (parsed.protocol !== "https:") return "scheduling_url_rejected";
  if (parsed.username || parsed.password) return "scheduling_url_rejected";
  return null;
}

function plainText(value: string | null | undefined, max: number): string | null {
  if (typeof value !== "string") return null;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed || collapsed.length > max || UNSAFE_TEXT.test(collapsed)) return null;
  return collapsed;
}

function safeToken(value: string | null): string | null {
  if (!value) return null;
  const token = value.trim();
  return TOKEN.test(token) ? token : null;
}

function emptyToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed ? trimmed : null;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
