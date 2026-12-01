import {
  nativeFunnelPublicRoute,
  nativeFunnelTemplate,
  normalizeNativeFunnelSlug,
  validateNativeFunnelContent,
  type NativeFunnelContent,
  type NativeFunnelTemplateKey,
} from "@sa360/shared";

/**
 * Parsing for the public native funnel payload.
 *
 * Kept out of the server-only loader so the refusal rules are directly
 * testable. Anything short of a valid published revision returns `null`, and
 * the route turns that into a 404 — so a draft, an archived funnel, an unknown
 * slug, a dark flag, and an unreachable API are indistinguishable outside.
 */

export type PublishedNativeFunnel = {
  slug: string;
  publicRoute: string;
  name: string;
  templateKey: NativeFunnelTemplateKey;
  publishedRevisionNumber: number;
  content: NativeFunnelContent;
};

export function parsePublishedNativeFunnel(payload: unknown): PublishedNativeFunnel | null {
  if (typeof payload !== "object" || payload === null) return null;
  const envelope = payload as { ok?: unknown; contractVersion?: unknown; funnel?: unknown };
  if (envelope.ok !== true || envelope.contractVersion !== "native_funnel_v1") return null;
  if (typeof envelope.funnel !== "object" || envelope.funnel === null) return null;

  const funnel = envelope.funnel as Record<string, unknown>;
  if (funnel.leadDeliveryEnabled !== false) return null;
  const normalized =
    typeof funnel.slug === "string"
      ? normalizeNativeFunnelSlug(funnel.slug)
      : ({ ok: false } as const);
  if (!normalized.ok) return null;
  if (funnel.publicRoute !== nativeFunnelPublicRoute(normalized.slug)) return null;
  const templateKey =
    typeof funnel.templateKey === "string" ? nativeFunnelTemplate(funnel.templateKey) : null;
  if (!templateKey) return null;
  if (typeof funnel.name !== "string" || funnel.name.trim() === "") return null;
  if (typeof funnel.publishedRevisionNumber !== "number" || funnel.publishedRevisionNumber < 1) {
    return null;
  }
  const content = validateNativeFunnelContent(funnel.content);
  if (!content.ok) return null;

  return {
    slug: normalized.slug,
    publicRoute: normalized.publicRoute,
    name: funnel.name,
    templateKey,
    publishedRevisionNumber: funnel.publishedRevisionNumber,
    content: content.content,
  };
}
