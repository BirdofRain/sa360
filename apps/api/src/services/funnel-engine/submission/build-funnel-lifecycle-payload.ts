import {
  CAMPAIGN_LEAD_TYPE_LABELS,
  CAMPAIGN_LEAD_TYPE_NICHES,
  type CampaignLeadTypeKey,
} from "@sa360/shared";

import { lifecycleEventSchema } from "../../../schemas/lifecycle-event.schema.js";
import { deriveSourcePlatform, type FunnelAttribution } from "../attribution/attribution-capture.js";
import type { FunnelBrandConfig, FunnelVersion } from "../config/funnel-config.schema.js";
import { indexSteps, walkPath } from "../engine/path.js";
import type { FunnelSession } from "../types.js";
import type { ConsentEvidence, FunnelSubmissionPayload } from "./funnel-submission-adapter.js";

/**
 * Synthetic house identifier for first-party funnel leads. Local development
 * and tests only. No production ClientAccount exists for it, and Phase 1 never
 * creates one (Phase 1 record, decision 1).
 */
export const FUNNEL_HOUSE_CLIENT_ACCOUNT_ID = "sa360_funnel" as const;

export const FUNNEL_LIFECYCLE_SCHEMA_VERSION = "MASTER 2.0" as const;

function definedEntries(record: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function lifecycleAttribution(attribution: FunnelAttribution): Record<string, string> {
  return definedEntries({
    source_platform: deriveSourcePlatform(attribution) ?? "sa360_funnel",
    source_type: "first_party_funnel",
    fbclid: attribution.fbclid,
    fbc: attribution.fbc,
    fbp: attribution.fbp,
    utm_source: attribution.utm_source,
    utm_medium: attribution.utm_medium,
    utm_campaign: attribution.utm_campaign,
    utm_content: attribution.utm_content,
    utm_term: attribution.utm_term,
    campaign_id: attribution.campaign_id,
    adset_id: attribution.adset_id,
    ad_id: attribution.ad_id,
  });
}

/** Subsequent touch rides in the routing passthrough: the strict attribution schema holds first touch only. */
function subsequentTouch(attribution: FunnelAttribution): Record<string, string> {
  return definedEntries({
    observed_at: attribution.capturedAt,
    fbclid: attribution.fbclid,
    utm_source: attribution.utm_source,
    utm_medium: attribution.utm_medium,
    utm_campaign: attribution.utm_campaign,
    utm_content: attribution.utm_content,
    utm_term: attribution.utm_term,
    campaign_id: attribution.campaign_id,
    adset_id: attribution.adset_id,
    ad_id: attribution.ad_id,
    placement: attribution.placement,
  });
}

export type BuildPayloadInput = {
  session: FunnelSession;
  version: FunnelVersion;
  brand: FunnelBrandConfig;
  leadTypeKey: CampaignLeadTypeKey;
  consent: ConsentEvidence;
  now: Date;
};

/**
 * Builds the synthetic submission payload (Phase 0 sections 6.5.4, 6.10). The
 * lifecycle portion is always validated with `lifecycleEventSchema`, in mock
 * mode too, so the contract cannot drift.
 */
export function buildFunnelSubmissionPayload(input: BuildPayloadInput): FunnelSubmissionPayload {
  const { session, version, brand, leadTypeKey, consent, now } = input;
  const contact = session.contact;
  const geo = session.geo;
  if (!contact || !geo) throw new Error("Cannot build a submission payload before contact and ZIP are answered");

  const first = session.attribution.firstTouch;
  const niche = CAMPAIGN_LEAD_TYPE_NICHES[leadTypeKey];
  const walk = walkPath(version.config, session);
  const stepByKey = indexSteps(version.config);

  const nicheAnswers: Record<string, string> = {};
  let coverageAmount: string | undefined;
  for (const key of walk.visited) {
    const step = stepByKey.get(key);
    const answer = session.answers[key];
    if (!step || answer === undefined || !step.leadMapping) continue;
    if (step.leadMapping.kind === "coverage_amount") coverageAmount = answer;
    else nicheAnswers[step.leadMapping.field] = answer;
  }

  const phoneDigits = contact.phoneE164.replace(/\D/g, "").slice(-10);
  const leadUid = `funnel_${session.sessionId}`;

  const routing: Record<string, unknown> = {
    niche_key: niche.inventoryNicheKey,
    ...(first.placement ? { placement: first.placement } : {}),
    ...(first.site_source_name ? { site_source_name: first.site_source_name } : {}),
    funnel_key: session.funnelKey,
    funnel_version: String(session.funnelVersion),
    funnel_config_hash: version.configHash,
    brand_key: brand.brandKey,
    presentation_variant: session.presentationVariant,
    lead_type_key: leadTypeKey,
    submission_mode: "mock",
    ...(session.attribution.lastObserved
      ? {
          subsequent_touch: subsequentTouch(session.attribution.lastObserved),
          subsequent_touch_count: session.attribution.observedCount,
        }
      : {}),
  };

  const lifecycle = lifecycleEventSchema.parse({
    schema_version: FUNNEL_LIFECYCLE_SCHEMA_VERSION,
    client_account_id: FUNNEL_HOUSE_CLIENT_ACCOUNT_ID,
    contact: {
      lead_uid: leadUid,
      first_name: contact.firstName,
      last_name: contact.lastName,
      email: contact.email,
      phone_e164: contact.phoneE164,
      phone_digits: phoneDigits,
      state: geo.state,
      zip: geo.zip5,
      country: "US",
    },
    attribution: lifecycleAttribution(first),
    state: {
      lead_type: CAMPAIGN_LEAD_TYPE_LABELS[leadTypeKey],
      lifecycle_stage: "NEW",
      routing_status: "RECEIVED",
    },
    event: {
      event_uuid: `funnel-${session.sessionId}`,
      event_name_internal: "lead_created",
      event_name_meta: "Lead",
      event_time_unix: Math.floor(now.getTime() / 1000),
      send_to_meta: false,
    },
    routing,
    lead_details: {
      ...(coverageAmount ? { coverage_amount: coverageAmount } : {}),
      ...(Object.keys(nicheAnswers).length > 0 ? { niche: nicheAnswers } : {}),
    },
  });

  const proofEnvelope: Record<string, unknown> = {
    ...lifecycle,
    source_lead_id: session.sessionId,
    landing_page_url: consent.pageUrl,
    submitted_at: consent.consentedAt,
    ...(consent.ipAddress ? { ip_address: consent.ipAddress, ip_address_trust: consent.ipTrust } : {}),
    ...(consent.userAgent ? { user_agent: consent.userAgent } : {}),
    consent: {
      consent_text: consent.disclosureText,
      consent_version: consent.disclosureVersionKey,
      consent_text_sha256: consent.disclosureTextHash,
      seller_names: consent.sellerNames,
      checkbox_state: consent.checkboxState,
      submit_button_label: consent.submitButtonLabel,
      captured_at: consent.consentedAt,
      privacy_policy_url: consent.privacyPolicyUrl,
      terms_url: consent.termsUrl,
    },
  };

  return { lifecycle, proofEnvelope };
}
