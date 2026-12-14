import type {
  FunnelBrandView,
  FunnelPresentationCopy,
  FunnelStepView,
  FunnelStepViewStep,
} from "@sa360/shared";

import { resolvePresentation } from "../attribution/presentation-match.js";
import type { FunnelBrandConfig, FunnelStepConfig, FunnelVersion } from "../config/funnel-config.schema.js";
import type { FunnelSession } from "../types.js";
import { renderDisclosure } from "./consent.js";
import { canGoBack } from "./step-machine.js";
import { indexSteps, minStepsToConsent } from "./path.js";

/**
 * Projects a session onto the only shape the browser may see (Phase 0 section 7).
 *
 * Built field by field from an explicit allowlist. It never spreads a config
 * object, so a field added to the private config later cannot leak by default.
 * It never includes other steps, branch rules, `defaultNext`, availability
 * data, attribution, or the presentation variant key.
 */

function brandView(brand: FunnelBrandConfig): FunnelBrandView {
  return {
    displayName: brand.displayName,
    legalEntityName: brand.legalEntityName,
    theme: {
      primaryColor: brand.theme.primaryColor,
      accentColor: brand.theme.accentColor,
      ...(brand.theme.logoUrl ? { logoUrl: brand.theme.logoUrl } : {}),
      ...(brand.theme.fontFamily ? { fontFamily: brand.theme.fontFamily } : {}),
    },
    privacyPolicyUrl: brand.privacyPolicyUrl,
    termsUrl: brand.termsUrl,
  };
}

function presentationView(copy: ReturnType<typeof resolvePresentation>): FunnelPresentationCopy {
  return {
    headline: copy.headline,
    ...(copy.subheadline ? { subheadline: copy.subheadline } : {}),
    ...(copy.heroImageUrl ? { heroImageUrl: copy.heroImageUrl } : {}),
    ...(copy.offerBullets ? { offerBullets: [...copy.offerBullets] } : {}),
  };
}

function progressPercent(version: FunnelVersion, session: FunnelSession): number {
  if (session.status === "completed") return 100;
  const done = session.history.length;
  const remaining = minStepsToConsent(version.config, session.currentStepKey);
  if (!Number.isFinite(remaining)) return 0;
  const percent = Math.floor((done / (done + remaining)) * 100 / 5) * 5;
  return Math.min(95, Math.max(0, percent));
}

function nationalPhone(phoneE164: string): string {
  const digits = phoneE164.replace(/\D/g, "").slice(-10);
  return digits.length === 10 ? `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}` : "";
}

function prefillFor(step: FunnelStepConfig, session: FunnelSession): Record<string, string> | undefined {
  if (session.lastRejection?.stepKey === step.key && session.lastRejection.values) {
    return session.lastRejection.values;
  }
  switch (step.type) {
    case "zip": {
      const zip = session.answers[step.key];
      return zip ? { zip } : undefined;
    }
    case "single_choice": {
      const value = session.answers[step.key];
      return value ? { value } : undefined;
    }
    case "contact": {
      const contact = session.contact;
      return contact
        ? {
            firstName: contact.firstName,
            lastName: contact.lastName,
            email: contact.email,
            phone: nationalPhone(contact.phoneE164),
          }
        : undefined;
    }
    case "consent":
      return undefined;
  }
}

function stepView(
  step: FunnelStepConfig,
  session: FunnelSession,
  version: FunnelVersion,
  brand: FunnelBrandConfig
): FunnelStepViewStep {
  const base = {
    key: step.key,
    type: step.type,
    prompt: step.prompt,
    ...(step.helpText ? { helpText: step.helpText } : {}),
  };
  const prefill = prefillFor(step, session);
  const prefillPart = prefill ? { prefill: { ...prefill } } : {};

  switch (step.type) {
    case "zip":
      return { ...base, ...prefillPart };
    case "single_choice":
      return {
        ...base,
        options: step.options.map((option) => ({ value: option.value, label: option.label })),
        ...prefillPart,
      };
    case "contact":
      return {
        ...base,
        fields: step.fields.map((field) => ({
          name: field.name,
          label: field.label,
          inputMode: field.inputMode,
          autocomplete: field.autocomplete,
          maxLength: field.maxLength,
          type: field.type,
        })),
        ...prefillPart,
      };
    case "consent": {
      const disclosure = renderDisclosure(version.config, brand);
      return {
        ...base,
        consent: {
          disclosureText: disclosure.text,
          disclosureVersionKey: disclosure.versionKey,
          disclosureTextHash: disclosure.textHash,
          submitButtonLabel: disclosure.submitButtonLabel,
        },
      };
    }
  }
}

export function buildFunnelStepView(input: {
  version: FunnelVersion;
  brand: FunnelBrandConfig;
  session: FunnelSession;
}): FunnelStepView {
  const { version, brand, session } = input;
  const config = version.config;
  const base = {
    revision: session.revision,
    brand: brandView(brand),
    presentation: presentationView(resolvePresentation(config, session.presentationVariant)),
    progress: { percent: progressPercent(version, session) },
    canGoBack: canGoBack(session),
  };

  if (session.status === "completed") {
    return { ...base, status: "completed", outcome: { ...config.consent.completion } };
  }
  if (session.status === "disqualified" && session.disqualification) {
    const outcome = config.disqualifications[session.disqualification.key];
    return {
      ...base,
      status: "disqualified",
      ...(outcome ? { outcome: { headline: outcome.headline, body: outcome.body } } : {}),
    };
  }

  const step = indexSteps(config).get(session.currentStepKey);
  const rejection =
    session.lastRejection && session.lastRejection.stepKey === session.currentStepKey
      ? session.lastRejection.errors.map((error) => ({ field: error.field, message: error.message }))
      : undefined;
  return {
    ...base,
    status: "active",
    ...(step ? { step: stepView(step, session, version, brand) } : {}),
    ...(rejection && rejection.length > 0 ? { errors: rejection } : {}),
  };
}

/** The view for a visitor with no session yet: the entry step and default or matched presentation. */
export function buildEntryView(input: {
  version: FunnelVersion;
  brand: FunnelBrandConfig;
  presentationVariant: string;
}): FunnelStepView {
  const { version, brand } = input;
  const entry = indexSteps(version.config).get(version.config.entryStepKey)!;
  return {
    status: "active",
    revision: 0,
    brand: brandView(brand),
    presentation: presentationView(resolvePresentation(version.config, input.presentationVariant)),
    progress: { percent: 0 },
    canGoBack: false,
    step: stepView(
      entry,
      { answers: {}, lastRejection: undefined } as unknown as FunnelSession,
      version,
      brand
    ),
  };
}
