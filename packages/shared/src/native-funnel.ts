/**
 * Native (SA360/LAL-hosted) funnel draft contract.
 *
 * contractVersion: native_funnel_v1
 *
 * This module is the persistence-side continuation of funnel_management_v1
 * (B03). funnel_management_v1 plans a duplicate and never writes; this
 * contract describes a funnel draft that is stored, edited, revised, and —
 * when two separate flags are on — rendered on a native public route.
 *
 * Boundaries that stay fixed here:
 * - Canonical identity is `SourceFunnel.id`. A duplicate always gets a new one.
 * - Scheduling URL and CTA persistence stay on lal_funnel_operator_settings_v1
 *   (B01). This contract records the association only and stores no
 *   scheduling column of its own.
 * - Aged Vet Leads copy stays on landing_content_v1 (B02). This contract never
 *   reads or writes B02's AdminRuntimeSetting document.
 * - Lead delivery is never activated by anything in this module.
 */

import {
  FUNNEL_CTA_LABEL_MAX_LENGTH,
  FUNNEL_DUPLICATION_FORBIDDEN,
  FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION,
  normalizeManagedPublicRoute,
  type FunnelDuplicationForbidden,
} from "./funnel-management.js";

export const NATIVE_FUNNEL_CONTRACT_VERSION = "native_funnel_v1" as const;

/** Provider value for a funnel SA360 itself hosts. */
export const NATIVE_FUNNEL_PROVIDER = "sa360_hosted" as const;

/** Operator drafts: create, duplicate, rename, edit, publish, archive, restore. */
export const NATIVE_FUNNEL_DRAFTS_FLAG = "SA360_NATIVE_FUNNEL_DRAFTS_ENABLED" as const;

/** Public `/f/{slug}` rendering. Separate from the drafts flag and off by default. */
export const NATIVE_FUNNEL_PUBLIC_RENDERING_FLAG =
  "SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED" as const;

export const NATIVE_FUNNEL_ROUTE_PREFIX = "/f/" as const;

/**
 * Most recent revision summaries a view returns. Revision rows are append-only
 * and are never deleted, so history older than this stays readable in the
 * database and in the audit trail.
 */
export const NATIVE_FUNNEL_REVISION_VIEW_LIMIT = 50;

export const NATIVE_FUNNEL_LIMIT = {
  name: 120,
  headline: 160,
  subheadline: 280,
  bodyParagraph: 600,
  bodyParagraphs: 8,
  ctaLabel: FUNNEL_CTA_LABEL_MAX_LENGTH,
  note: 200,
} as const;

/**
 * A duplicate copies template reference and plain-text content only.
 * The list is funnel_management_v1's, unchanged, so the planner and the
 * persistence path cannot drift apart.
 */
export const NATIVE_FUNNEL_DUPLICATE_FORBIDDEN: readonly FunnelDuplicationForbidden[] =
  FUNNEL_DUPLICATION_FORBIDDEN;

export type NativeFunnelLifecycle = "draft" | "published" | "archived";

export type NativeFunnelRevisionKind = "draft_save" | "publish" | "restore";

export type NativeFunnelTemplateKey = "lal_basic_lead_capture" | "lal_scheduling_offer";

export const NATIVE_FUNNEL_TEMPLATES: readonly {
  key: NativeFunnelTemplateKey;
  label: string;
  description: string;
}[] = [
  {
    key: "lal_basic_lead_capture",
    label: "Basic lead capture",
    description: "Headline, subheadline, body copy, and one CTA label.",
  },
  {
    key: "lal_scheduling_offer",
    label: "Scheduling offer",
    description: "Same copy fields, with the CTA pointed at the funnel's scheduling link.",
  },
];

export type NativeFunnelContent = {
  headline: string;
  subheadline: string;
  bodyCopy: string[];
  ctaLabel: string;
};

export type NativeFunnelContentIssue = {
  path: string;
  message: string;
};

export type NativeFunnelRevisionSummary = {
  revisionNumber: number;
  kind: NativeFunnelRevisionKind;
  note: string | null;
  actor: string;
  createdAt: string;
  restoredFrom: number | null;
};

/**
 * Scheduling association. `sourceFunnelId` is this funnel's own identity, so a
 * duplicate points at its own B01 row and can never inherit the original's
 * scheduling settings.
 */
export type NativeFunnelSchedulingAssociation = {
  contractVersion: typeof FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION;
  sourceFunnelId: string;
  persistence: "delegated_to_b01";
  adminEndpoint: string;
  /** True only when the B01 operator-settings store is present in this build. */
  storeAvailable: boolean;
};

export type NativeFunnelAttribution = {
  contractVersion: typeof NATIVE_FUNNEL_CONTRACT_VERSION;
  provider: typeof NATIVE_FUNNEL_PROVIDER;
  /** Canonical funnel identity. Independent for every funnel and duplicate. */
  sourceFunnelId: string;
  /** Wire value an intake adapter would record as the campaign/source key. */
  sourceCampaignId: string;
  publicRoute: string;
  /** No counts are copied onto a duplicate and none are projected here. */
  countsAvailable: false;
};

export type NativeFunnelView = {
  contractVersion: typeof NATIVE_FUNNEL_CONTRACT_VERSION;
  sourceFunnelId: string;
  nativeFunnelId: string;
  name: string;
  slug: string;
  publicRoute: string;
  templateKey: NativeFunnelTemplateKey;
  lifecycle: NativeFunnelLifecycle;
  /** Optimistic concurrency token. Every write must send the value it read. */
  revision: number;
  draft: NativeFunnelContent;
  draftUpdatedAt: string | null;
  publishedRevisionNumber: number | null;
  published: NativeFunnelContent | null;
  publishedAt: string | null;
  revisions: NativeFunnelRevisionSummary[];
  leadDeliveryEnabled: false;
  publiclyAccessible: boolean;
  duplicatedFromSourceFunnelId: string | null;
  archivedAt: string | null;
  scheduling: NativeFunnelSchedulingAssociation;
  attribution: NativeFunnelAttribution;
};

const PLAIN_TEXT_UNSAFE = /[<>&]|[\u0000-\u001F\u007F]|javascript:|data:|vbscript:|&#/i;

const SLUG_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;

export function nativeFunnelDraftsEnabled(flag: string | undefined | null): boolean {
  return flag === "true";
}

export function nativeFunnelPublicRenderingEnabled(flag: string | undefined | null): boolean {
  return flag === "true";
}

export function nativeFunnelPublicRoute(slug: string): string {
  return `${NATIVE_FUNNEL_ROUTE_PREFIX}${slug}`;
}

/** True for a public native funnel path, including a trailing-slash form. */
export function isNativeFunnelPublicPath(pathname: string): boolean {
  const normalized =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.replace(/\/+$/, "") || "/"
      : pathname;
  if (!normalized.startsWith(NATIVE_FUNNEL_ROUTE_PREFIX)) return false;
  return normalizeNativeFunnelSlug(normalized.slice(NATIVE_FUNNEL_ROUTE_PREFIX.length)).ok;
}

/**
 * Normalize an operator-entered slug. Route uniqueness is enforced by the
 * database; this only decides whether the shape is a legal native route.
 * Delegates the route check to funnel_management_v1 so `/f/{slug}` has one
 * definition across the planner and the persistence path.
 */
export function normalizeNativeFunnelSlug(
  raw: string
): { ok: true; slug: string; publicRoute: string } | { ok: false; reason: string } {
  const candidate = raw.trim().toLowerCase();
  if (!candidate) return { ok: false, reason: "slug_empty" };
  const withPrefix = candidate.startsWith(NATIVE_FUNNEL_ROUTE_PREFIX)
    ? candidate
    : nativeFunnelPublicRoute(candidate);
  const route = normalizeManagedPublicRoute("sa360_hosted", withPrefix);
  if (!route.ok) return { ok: false, reason: route.reason };
  const slug = route.publicRoute.slice(NATIVE_FUNNEL_ROUTE_PREFIX.length);
  if (!SLUG_RE.test(slug)) return { ok: false, reason: "slug_invalid" };
  return { ok: true, slug, publicRoute: route.publicRoute };
}

/**
 * Suggest the next free slug for a duplicate. The caller supplies the slugs
 * already taken; this never queries and never reuses the source slug.
 */
export function suggestDuplicateSlug(sourceSlug: string, taken: Iterable<string>): string | null {
  const base = normalizeNativeFunnelSlug(sourceSlug);
  if (!base.ok) return null;
  const used = new Set<string>();
  for (const value of taken) {
    const normalized = normalizeNativeFunnelSlug(value);
    if (normalized.ok) used.add(normalized.slug);
  }
  const stem = base.slug.replace(/-copy(-\d+)?$/, "");
  for (let attempt = 1; attempt <= 50; attempt += 1) {
    const candidate = attempt === 1 ? `${stem}-copy` : `${stem}-copy-${attempt}`;
    const normalized = normalizeNativeFunnelSlug(candidate);
    if (normalized.ok && !used.has(normalized.slug)) return normalized.slug;
  }
  return null;
}

export function nativeFunnelTemplate(key: string): NativeFunnelTemplateKey | null {
  return NATIVE_FUNNEL_TEMPLATES.some((template) => template.key === key)
    ? (key as NativeFunnelTemplateKey)
    : null;
}

export function defaultNativeFunnelContent(name: string): NativeFunnelContent {
  const headline = plainText(name, NATIVE_FUNNEL_LIMIT.headline) ?? "New funnel";
  return {
    headline,
    subheadline: "",
    bodyCopy: [],
    ctaLabel: "Get started",
  };
}

export function cloneNativeFunnelContent(content: NativeFunnelContent): NativeFunnelContent {
  return {
    headline: content.headline,
    subheadline: content.subheadline,
    bodyCopy: [...content.bodyCopy],
    ctaLabel: content.ctaLabel,
  };
}

export function nativeFunnelContentEquals(
  left: NativeFunnelContent,
  right: NativeFunnelContent
): boolean {
  return (
    left.headline === right.headline &&
    left.subheadline === right.subheadline &&
    left.ctaLabel === right.ctaLabel &&
    left.bodyCopy.length === right.bodyCopy.length &&
    left.bodyCopy.every((paragraph, index) => paragraph === right.bodyCopy[index])
  );
}

export function validateNativeFunnelName(
  value: unknown
): { ok: true; name: string } | { ok: false; issues: NativeFunnelContentIssue[] } {
  const name = plainText(value, NATIVE_FUNNEL_LIMIT.name);
  if (!name) {
    return {
      ok: false,
      issues: [{ path: "name", message: "Enter a plain-text funnel name." }],
    };
  }
  return { ok: true, name };
}

export function validateNativeFunnelNote(
  value: unknown
): { ok: true; note: string | null } | { ok: false; issues: NativeFunnelContentIssue[] } {
  if (value === null || value === undefined || value === "") return { ok: true, note: null };
  const note = plainText(value, NATIVE_FUNNEL_LIMIT.note);
  if (!note) {
    return { ok: false, issues: [{ path: "note", message: "The note must be plain text." }] };
  }
  return { ok: true, note };
}

/**
 * Validate a whole content document. Rejection never echoes the rejected
 * string, so a stored audit row cannot replay an injected payload.
 */
export function validateNativeFunnelContent(
  value: unknown
):
  | { ok: true; content: NativeFunnelContent }
  | { ok: false; issues: NativeFunnelContentIssue[] } {
  const issues: NativeFunnelContentIssue[] = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, issues: [{ path: "", message: "Content must be an object." }] };
  }
  const record = value as Record<string, unknown>;
  const allowed = new Set(["headline", "subheadline", "bodyCopy", "ctaLabel"]);
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) issues.push({ path: key, message: "Unknown content field." });
  }

  const headline = plainText(record.headline, NATIVE_FUNNEL_LIMIT.headline);
  if (!headline) {
    issues.push({
      path: "headline",
      message: `Enter a plain-text headline of at most ${NATIVE_FUNNEL_LIMIT.headline} characters.`,
    });
  }

  const subheadline = optionalPlainText(record.subheadline, NATIVE_FUNNEL_LIMIT.subheadline);
  if (subheadline === null) {
    issues.push({
      path: "subheadline",
      message: `The subheadline must be plain text of at most ${NATIVE_FUNNEL_LIMIT.subheadline} characters.`,
    });
  }

  const ctaLabel = plainText(record.ctaLabel, NATIVE_FUNNEL_LIMIT.ctaLabel);
  if (!ctaLabel) {
    issues.push({
      path: "ctaLabel",
      message: `Enter a plain-text CTA label of at most ${NATIVE_FUNNEL_LIMIT.ctaLabel} characters.`,
    });
  }

  const bodyCopy: string[] = [];
  if (record.bodyCopy !== undefined) {
    if (!Array.isArray(record.bodyCopy)) {
      issues.push({ path: "bodyCopy", message: "Body copy must be a list of paragraphs." });
    } else if (record.bodyCopy.length > NATIVE_FUNNEL_LIMIT.bodyParagraphs) {
      issues.push({
        path: "bodyCopy",
        message: `Body copy allows at most ${NATIVE_FUNNEL_LIMIT.bodyParagraphs} paragraphs.`,
      });
    } else {
      record.bodyCopy.forEach((paragraph, index) => {
        const text = plainText(paragraph, NATIVE_FUNNEL_LIMIT.bodyParagraph);
        if (!text) {
          issues.push({
            path: `bodyCopy.${index}`,
            message: `Each paragraph must be plain text of at most ${NATIVE_FUNNEL_LIMIT.bodyParagraph} characters.`,
          });
          return;
        }
        bodyCopy.push(text);
      });
    }
  }

  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    content: {
      headline: headline as string,
      subheadline: subheadline as string,
      bodyCopy,
      ctaLabel: ctaLabel as string,
    },
  };
}

export function nativeFunnelAdminSchedulingEndpoint(sourceFunnelId: string): string {
  return `/admin/v1/source-funnels/${encodeURIComponent(sourceFunnelId)}/operator-settings`;
}

export function nativeFunnelSchedulingAssociation(input: {
  sourceFunnelId: string;
  storeAvailable: boolean;
}): NativeFunnelSchedulingAssociation {
  return {
    contractVersion: FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION,
    sourceFunnelId: input.sourceFunnelId,
    persistence: "delegated_to_b01",
    adminEndpoint: nativeFunnelAdminSchedulingEndpoint(input.sourceFunnelId),
    storeAvailable: input.storeAvailable,
  };
}

/**
 * Attribution identity for a native funnel. `sourceCampaignId` is derived from
 * the immutable slug so a published link and a recorded lead agree, and so a
 * duplicate is never attributed to its source.
 */
export function nativeFunnelAttribution(input: {
  sourceFunnelId: string;
  slug: string;
}): NativeFunnelAttribution {
  return {
    contractVersion: NATIVE_FUNNEL_CONTRACT_VERSION,
    provider: NATIVE_FUNNEL_PROVIDER,
    sourceFunnelId: input.sourceFunnelId,
    sourceCampaignId: `sa360_funnel:${input.slug}`,
    publicRoute: nativeFunnelPublicRoute(input.slug),
    countsAvailable: false,
  };
}

/**
 * Fields a duplicate inherits. Everything else in
 * NATIVE_FUNNEL_DUPLICATE_FORBIDDEN is left behind, including the source's
 * slug, publish state, scheduling row, and lead delivery.
 */
export type NativeFunnelDuplicateDraft = {
  name: string;
  slug: string;
  templateKey: NativeFunnelTemplateKey;
  content: NativeFunnelContent;
  lifecycle: "draft";
  leadDeliveryEnabled: false;
  publiclyAccessible: false;
  forbidden: readonly FunnelDuplicationForbidden[];
};

export function planNativeFunnelDuplicate(input: {
  source: {
    name: string;
    slug: string;
    templateKey: NativeFunnelTemplateKey;
    /** The source's current draft. A published revision is not inherited as published. */
    draft: NativeFunnelContent;
  };
  requestedSlug: string;
  requestedName?: string | null;
}):
  | { ok: true; draft: NativeFunnelDuplicateDraft }
  | { ok: false; issues: NativeFunnelContentIssue[] } {
  const slug = normalizeNativeFunnelSlug(input.requestedSlug);
  if (!slug.ok) {
    return { ok: false, issues: [{ path: "slug", message: slugMessage(slug.reason) }] };
  }
  const sourceSlug = normalizeNativeFunnelSlug(input.source.slug);
  if (sourceSlug.ok && sourceSlug.slug === slug.slug) {
    return {
      ok: false,
      issues: [{ path: "slug", message: "A duplicate needs a route of its own." }],
    };
  }
  const requested = input.requestedName?.trim()
    ? input.requestedName
    : `${input.source.name} copy`;
  const name = validateNativeFunnelName(requested);
  if (!name.ok) return { ok: false, issues: name.issues };
  const content = validateNativeFunnelContent(input.source.draft);
  if (!content.ok) return { ok: false, issues: content.issues };
  return {
    ok: true,
    draft: {
      name: name.name,
      slug: slug.slug,
      templateKey: input.source.templateKey,
      content: content.content,
      lifecycle: "draft",
      leadDeliveryEnabled: false,
      publiclyAccessible: false,
      forbidden: NATIVE_FUNNEL_DUPLICATE_FORBIDDEN,
    },
  };
}

export function slugMessage(reason: string): string {
  switch (reason) {
    case "slug_empty":
      return "Enter a route slug.";
    case "route_unsafe":
      return "That route slug contains characters that are not allowed.";
    default:
      return "Route slugs use 2–63 lowercase letters, digits, and hyphens.";
  }
}

/** A published native funnel is publicly accessible; a draft or archive is not. */
export function nativeFunnelPubliclyAccessible(input: {
  lifecycle: NativeFunnelLifecycle;
  publishedRevisionNumber: number | null;
}): boolean {
  return input.lifecycle === "published" && input.publishedRevisionNumber !== null;
}

function plainText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed || collapsed.length > max || PLAIN_TEXT_UNSAFE.test(collapsed)) return null;
  return collapsed;
}

/** Empty is allowed; `null` means the value was present and rejected. */
function optionalPlainText(value: unknown, max: number): string | null {
  if (value === undefined || value === null || value === "") return "";
  return plainText(value, max);
}
