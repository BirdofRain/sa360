import { FUNNEL_CTA_LABEL_MAX_LENGTH, FUNNEL_SCHEDULING_URL_MAX_LENGTH } from "@sa360/shared";

export type FunnelSchedulingUrlErrorCode =
  | "scheduling_url_required"
  | "scheduling_url_not_https"
  | "scheduling_url_invalid"
  | "scheduling_url_too_long"
  | "cta_label_required"
  | "cta_label_too_long";

export type FunnelSchedulingUrlPreview = {
  schedulingUrl: string;
  schedulingHost: string;
  schedulingPathPrefix: string;
};

/**
 * Canonical HTTPS scheduling destination. Rejects credentials, fragments, and non-HTTPS schemes.
 */
export function normalizeFunnelSchedulingUrl(raw: string): FunnelSchedulingUrlPreview | FunnelSchedulingUrlErrorCode {
  const trimmed = raw.trim();
  if (!trimmed) return "scheduling_url_required";
  if (trimmed.length > FUNNEL_SCHEDULING_URL_MAX_LENGTH) return "scheduling_url_too_long";
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return "scheduling_url_invalid";
  }
  if (url.protocol !== "https:") return "scheduling_url_not_https";
  if (url.username || url.password) return "scheduling_url_invalid";
  if (!url.hostname || url.hostname.endsWith(".")) return "scheduling_url_invalid";
  const pathPrefix = url.pathname && url.pathname !== "/" ? url.pathname.slice(0, 120) : "/";
  return {
    schedulingUrl: url.toString(),
    schedulingHost: url.hostname,
    schedulingPathPrefix: pathPrefix,
  };
}

export function normalizeFunnelCtaLabel(
  enabled: boolean,
  label: string | null | undefined
): { ok: true; label: string | null } | { ok: false; code: FunnelSchedulingUrlErrorCode } {
  if (!enabled) return { ok: true, label: null };
  const trimmed = (label ?? "").trim();
  if (!trimmed) return { ok: false, code: "cta_label_required" };
  if (trimmed.length > FUNNEL_CTA_LABEL_MAX_LENGTH) return { ok: false, code: "cta_label_too_long" };
  return { ok: true, label: trimmed };
}