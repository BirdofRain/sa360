import { createHmac } from "node:crypto";
import type { MetaWebhookConfig } from "../../lib/meta-webhook.js";
import type { FacebookLeadFields } from "./facebook-lead-normalizer.js";

/**
 * Meta Lead Ads Graph API client + webhook envelope extraction.
 *
 * The access token is only ever placed in the outbound Graph URL; it is never logged,
 * stored, or returned. Only the (token-free) Graph response body is persisted.
 */

export type MetaLeadgenEnvelope = {
  leadgenId: string;
  pageId?: string;
  formId?: string;
  adId?: string;
  adgroupId?: string;
  adAccountId?: string;
  campaignId?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmContent?: string;
  utmTerm?: string;
  createdTime?: string;
};

function asString(v: unknown): string | undefined {
  if (typeof v === "string") {
    const t = v.trim();
    return t.length > 0 ? t : undefined;
  }
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

/**
 * Extract leadgen change envelopes from a Meta Lead Ads webhook notification.
 * Tolerates missing/odd shapes by returning an empty array (caller logs + responds 200).
 */
export function extractLeadgenEnvelopes(body: unknown): MetaLeadgenEnvelope[] {
  if (!body || typeof body !== "object") return [];
  const entries = (body as Record<string, unknown>).entry;
  if (!Array.isArray(entries)) return [];

  const out: MetaLeadgenEnvelope[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const entryRec = entry as Record<string, unknown>;
    const entryPageId = asString(entryRec.id);
    const changes = entryRec.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes) {
      if (!change || typeof change !== "object") continue;
      const changeRec = change as Record<string, unknown>;
      if (asString(changeRec.field) !== "leadgen") continue;
      const value = changeRec.value;
      if (!value || typeof value !== "object") continue;
      const v = value as Record<string, unknown>;
      const leadgenId = asString(v.leadgen_id) ?? asString(v.leadgenId);
      if (!leadgenId) continue;
      const createdTimeRaw = v.created_time ?? v.createdTime;
      out.push({
        leadgenId,
        pageId: asString(v.page_id) ?? entryPageId,
        formId: asString(v.form_id),
        adId: asString(v.ad_id),
        adgroupId: asString(v.adgroup_id),
        adAccountId: asString(v.ad_account_id),
        campaignId: asString(v.campaign_id),
        utmSource: asString(v.utm_source),
        utmMedium: asString(v.utm_medium),
        utmCampaign: asString(v.utm_campaign),
        utmContent: asString(v.utm_content),
        utmTerm: asString(v.utm_term),
        createdTime:
          typeof createdTimeRaw === "number"
            ? new Date(createdTimeRaw * 1000).toISOString()
            : asString(createdTimeRaw),
      });
    }
  }
  return out;
}

export type MetaGraphLeadResult = {
  ok: boolean;
  status: number;
  body: Record<string, unknown> | null;
};

/**
 * Graph outcome classes used by the async meta-leadgen-fetch worker.
 * `token_unavailable` is decided before Graph is called (no Page-scoped token).
 */
export type MetaGraphOutcome =
  | "success"
  | "retryable_failure"
  | "non_retryable_failure"
  | "auth_failure"
  | "not_found"
  | "malformed"
  | "token_unavailable";

export type MetaGraphErrorDetail = {
  code: string | null;
  subcode: string | null;
  type: string | null;
  message: string | null;
  isTransient: boolean;
};

/** Token-free view of a Graph error body. Messages are truncated for storage. */
export function readMetaGraphError(body: Record<string, unknown> | null): MetaGraphErrorDetail | null {
  if (!body || typeof body !== "object") return null;
  const error = body.error;
  if (!error || typeof error !== "object") {
    const flat = asString(body.error);
    return flat ? { code: null, subcode: null, type: null, message: flat.slice(0, 200), isTransient: false } : null;
  }
  const rec = error as Record<string, unknown>;
  const code =
    typeof rec.code === "number" ? String(rec.code) : typeof rec.code === "string" ? rec.code : null;
  const subcode =
    typeof rec.error_subcode === "number"
      ? String(rec.error_subcode)
      : typeof rec.error_subcode === "string"
        ? rec.error_subcode
        : null;
  return {
    code,
    subcode,
    type: asString(rec.type) ?? null,
    message: asString(rec.message)?.slice(0, 200) ?? null,
    isTransient: rec.is_transient === true,
  };
}

function graphErrorCode(body: Record<string, unknown> | null): string | undefined {
  const detail = readMetaGraphError(body);
  return detail?.code ?? detail?.type ?? undefined;
}

/**
 * Graph rate limit / throttling codes: 4 (app), 17 (user), 32 (page), 613 (custom),
 * 80000–80014 (business use case). These arrive as HTTP 400, not 429.
 */
const RATE_LIMIT_CODES = new Set(["4", "17", "32", "613"]);
/** 1 = unknown API error, 2 = temporary service issue. Meta documents both as retry-safe. */
const TRANSIENT_CODES = new Set(["1", "2"]);
/** 10 = permission denied; 200–299 = missing a specific permission (e.g. leads_retrieval). */
function isPermissionCode(code: string): boolean {
  if (code === "10") return true;
  const n = Number(code);
  return Number.isInteger(n) && n >= 200 && n <= 299;
}
function isBusinessUseCaseRateLimit(code: string): boolean {
  const n = Number(code);
  return Number.isInteger(n) && n >= 80000 && n <= 80014;
}

function hasUsableLeadBody(body: Record<string, unknown> | null): boolean {
  if (!body || typeof body !== "object") return false;
  if (asString(body.id)) return true;
  return Array.isArray(body.field_data);
}

/**
 * Classify a Graph lead GET into retryable vs terminal outcomes.
 * Does not log or return the access token.
 *
 * Order matters: Graph reports rate limits and transient faults as HTTP 400
 * with a body code, so body codes are consulted before the generic 4xx rule.
 */
export function classifyMetaGraphResult(result: MetaGraphLeadResult): MetaGraphOutcome {
  const status = result.status;
  if (result.ok && hasUsableLeadBody(result.body)) return "success";
  if (result.ok && !hasUsableLeadBody(result.body)) return "malformed";

  if (status === 0) return "retryable_failure";
  if (status === 429) return "retryable_failure";
  if (status >= 500) return "retryable_failure";

  const detail = readMetaGraphError(result.body);
  const code = detail?.code ?? detail?.type;
  if (detail?.isTransient) return "retryable_failure";
  if (code && (RATE_LIMIT_CODES.has(code) || TRANSIENT_CODES.has(code) || isBusinessUseCaseRateLimit(code))) {
    return "retryable_failure";
  }

  if (status === 401 || status === 403) return "auth_failure";
  if (status === 404) return "not_found";

  if (code === "190" || code === "102" || code === "OAuthException") return "auth_failure";
  if (code && isPermissionCode(code)) return "auth_failure";
  // Follow-up, not changed here: Graph also returns code 100 for an unknown
  // field (HTTP 400), which is a request bug rather than a missing lead.
  // Every code 100 is still classified as not_found.
  if (code === "100" || code === "803") return "not_found";

  if (status >= 400 && status < 500) return "non_retryable_failure";
  return "retryable_failure";
}

export function isRetryableMetaGraphOutcome(outcome: MetaGraphOutcome): boolean {
  return outcome === "retryable_failure";
}

/**
 * Operator-facing diagnostic for a failed Graph lead fetch. Stored on
 * SourceLeadEvent.errorSummary and shown in Admin C.O.C. Never includes the token.
 */
export function describeMetaGraphFailure(input: {
  outcome: MetaGraphOutcome;
  status: number;
  body: Record<string, unknown> | null;
  leadgenId: string;
}): string {
  const detail = readMetaGraphError(input.body);
  const codeText = detail?.code
    ? ` Graph error ${detail.code}${detail.subcode ? `/${detail.subcode}` : ""}${
        detail.message ? `: ${detail.message}` : ""
      }.`
    : "";
  switch (input.outcome) {
    case "auth_failure":
      return `Meta Graph rejected the Page access token for leadgen ${input.leadgenId} (status ${input.status}).${codeText} The token is expired, revoked, or missing leads_retrieval / pages_manage_ads / pages_read_engagement for this Page. Raw notification retained. Rotate META_PAGE_ACCESS_TOKEN, verify Page access, then requeue the Graph fetch.`;
    case "not_found":
      return `Meta Graph could not return leadgen ${input.leadgenId} (status ${input.status}).${codeText} The lead may belong to a Page this token cannot read, may have been deleted, or the ID may be a test lead that expired. Raw notification retained; verify the Page/token pairing before requeueing.`;
    case "retryable_failure":
      return `Meta Graph lead fetch is temporarily unavailable for leadgen ${input.leadgenId} (status ${input.status}).${codeText} The worker will retry with backoff; no operator action is needed unless retries are exhausted.`;
    case "malformed":
      return `Meta Graph returned a response without lead fields for leadgen ${input.leadgenId} (status ${input.status}). Raw notification retained; inspect the Graph response and requeue if Meta corrected it.`;
    case "token_unavailable":
      return `No Page access token is available for leadgen ${input.leadgenId}. Raw notification retained; configure META_PAGE_ACCESS_TOKEN (and META_PAGE_ACCESS_TOKEN_PAGE_ID) for this Page, then requeue.`;
    case "non_retryable_failure":
      return `Meta Graph refused the lead fetch for leadgen ${input.leadgenId} (status ${input.status}).${codeText} Raw notification retained; review the Graph error, correct the app/Page configuration, then requeue.`;
    case "success":
      return "Meta Graph lead fetch succeeded.";
  }
}

export type MetaLeadFetcher = (
  leadgenId: string,
  config: MetaWebhookConfig
) => Promise<MetaGraphLeadResult>;

/** Bound Graph GET so a hung lead fetch cannot overlap a BullMQ stall (~30s). */
export const META_GRAPH_FETCH_TIMEOUT_MS = 25_000;

/**
 * Lead node fields for GET /{leadgen-id}. `form_name` is not a Lead field.
 * Graph v22.0 rejects the entire request with HTTP 400 and code 100 when it
 * is included, so it is omitted here. `form_id` stays. A form name already
 * present on a response is still read by `mapMetaLeadToFacebookFields`.
 */
const LEAD_FIELDS = [
  "id",
  "created_time",
  "ad_id",
  "ad_name",
  "adset_id",
  "adset_name",
  "campaign_id",
  "campaign_name",
  "form_id",
  "platform",
  "field_data",
].join(",");

/**
 * `appsecret_proof` = HMAC-SHA256(access_token, app_secret). Meta rejects server
 * calls without it when "Require App Secret" is enabled on the app; sending it is
 * harmless otherwise. Derived per call, never stored.
 */
export function buildMetaAppSecretProof(accessToken: string, appSecret: string): string {
  return createHmac("sha256", appSecret).update(accessToken, "utf8").digest("hex");
}

/** Default Graph API fetcher. Token stays in the URL only; never logged or returned. */
export const fetchMetaLeadDetails: MetaLeadFetcher = async (leadgenId, config) => {
  if (!config.accessToken) {
    return { ok: false, status: 401, body: { error: "missing_access_token" } };
  }
  const proof = config.appSecret
    ? `&appsecret_proof=${buildMetaAppSecretProof(config.accessToken, config.appSecret)}`
    : "";
  const url =
    `https://graph.facebook.com/${config.graphApiVersion}/${encodeURIComponent(leadgenId)}` +
    `?fields=${LEAD_FIELDS}&access_token=${encodeURIComponent(config.accessToken)}${proof}`;

  try {
    const response = await fetch(url, {
      method: "GET",
      signal: AbortSignal.timeout(META_GRAPH_FETCH_TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: response.ok, status: response.status, body };
  } catch {
    return { ok: false, status: 0, body: { error: "network_error" } };
  }
};

/** Build a token-free Graph-shaped body from fixture/test-lead fields (no live Meta token). */
export function buildFixtureGraphLead(
  leadgenId: string,
  fields: Partial<FacebookLeadFields> & { field_data?: unknown }
): Record<string, unknown> {
  const fieldData = Array.isArray(fields.field_data)
    ? fields.field_data
    : [
        ...(fields.firstName ? [{ name: "first_name", values: [fields.firstName] }] : []),
        ...(fields.lastName ? [{ name: "last_name", values: [fields.lastName] }] : []),
        ...(fields.email ? [{ name: "email", values: [fields.email] }] : []),
        ...(fields.phone ? [{ name: "phone_number", values: [fields.phone] }] : []),
        ...(fields.state ? [{ name: "state", values: [fields.state] }] : []),
        ...(fields.zip ? [{ name: "zip", values: [fields.zip] }] : []),
      ];
  return {
    id: leadgenId,
    created_time: fields.createdTime,
    ad_id: fields.adId,
    ad_name: fields.adName,
    adset_id: fields.adsetId,
    adset_name: fields.adsetName,
    campaign_id: fields.campaignId,
    campaign_name: fields.campaignName,
    form_id: fields.formId,
    form_name: fields.formName,
    platform: fields.platform,
    field_data: fieldData,
  };
}

const FIELD_ALIASES: Record<string, keyof FacebookLeadFields> = {
  email: "email",
  email_address: "email",
  phone: "phone",
  phone_number: "phone",
  first_name: "firstName",
  last_name: "lastName",
  state: "state",
  state_province: "state",
  province: "state",
  zip: "zip",
  zip_code: "zip",
  postal_code: "zip",
  postcode: "zip",
};

function readFieldData(graphLead: Record<string, unknown>): {
  mapped: Partial<FacebookLeadFields>;
  custom: Record<string, string>;
  fullName?: string;
} {
  const mapped: Partial<FacebookLeadFields> = {};
  const custom: Record<string, string> = {};
  let fullName: string | undefined;
  const fieldData = graphLead.field_data;
  if (!Array.isArray(fieldData)) return { mapped, custom, fullName };

  for (const field of fieldData) {
    if (!field || typeof field !== "object") continue;
    const rec = field as Record<string, unknown>;
    const name = asString(rec.name);
    if (!name) continue;
    const values = Array.isArray(rec.values) ? rec.values : [];
    const value = asString(values[0]);
    if (value === undefined) continue;
    const key = name.toLowerCase();
    if (key === "full_name" || key === "name") {
      fullName = value;
      continue;
    }
    const aliasKey = FIELD_ALIASES[key];
    if (aliasKey) {
      (mapped as Record<string, string>)[aliasKey] = value;
    } else {
      custom[name] = value;
    }
  }
  return { mapped, custom, fullName };
}

function splitFullName(fullName: string): { firstName?: string; lastName?: string } {
  const parts = fullName.trim().split(/\s+/);
  if (parts.length === 0) return {};
  if (parts.length === 1) return { firstName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
}

/** Merge the (token-free) Graph lead response with the webhook envelope into normalizer input. */
export function mapMetaLeadToFacebookFields(
  graphLead: Record<string, unknown>,
  envelope: MetaLeadgenEnvelope
): FacebookLeadFields {
  const { mapped, custom, fullName } = readFieldData(graphLead);
  const nameParts = fullName ? splitFullName(fullName) : {};
  const utm = (key: "utm_source" | "utm_medium" | "utm_campaign" | "utm_content" | "utm_term", envelopeValue?: string) =>
    asString(graphLead[key]) ?? custom?.[key] ?? envelopeValue;

  return {
    leadgenId: asString(graphLead.id) ?? envelope.leadgenId,
    pageId: envelope.pageId,
    formId: asString(graphLead.form_id) ?? envelope.formId,
    formName: asString(graphLead.form_name),
    adId: asString(graphLead.ad_id) ?? envelope.adId,
    adName: asString(graphLead.ad_name),
    adgroupId: asString(graphLead.adgroup_id) ?? envelope.adgroupId,
    adsetId: asString(graphLead.adset_id) ?? envelope.adgroupId,
    adsetName: asString(graphLead.adset_name),
    campaignId: asString(graphLead.campaign_id) ?? envelope.campaignId,
    campaignName: asString(graphLead.campaign_name),
    adAccountId: asString(graphLead.ad_account_id) ?? envelope.adAccountId,
    utmSource: utm("utm_source", envelope.utmSource),
    utmMedium: utm("utm_medium", envelope.utmMedium),
    utmCampaign: utm("utm_campaign", envelope.utmCampaign),
    utmContent: utm("utm_content", envelope.utmContent),
    utmTerm: utm("utm_term", envelope.utmTerm),
    platform: asString(graphLead.platform),
    createdTime: asString(graphLead.created_time) ?? envelope.createdTime,
    firstName: mapped.firstName ?? nameParts.firstName,
    lastName: mapped.lastName ?? nameParts.lastName,
    email: mapped.email,
    phone: mapped.phone,
    state: mapped.state,
    zip: mapped.zip,
    custom: Object.keys(custom).length > 0 ? custom : undefined,
  };
}
