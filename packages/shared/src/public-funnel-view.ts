/**
 * Public view model for the first-party consumer funnel engine.
 *
 * This is the ONLY funnel shape the browser (or the Next.js renderer) may see.
 * It carries the current question and navigation state. It never carries the
 * step graph, branch rules, validation rules, availability data, attribution,
 * scoring, buyer, price, or routing data.
 *
 * Types and a response guard only. Funnel configuration and rules live in
 * `apps/api` (docs/architecture/dynamic-funnel-engine-phase-0.md sections 4 and 7).
 */

export const FUNNEL_PUBLIC_STEP_TYPES = ["zip", "single_choice", "contact", "consent"] as const;
export type FunnelPublicStepType = (typeof FUNNEL_PUBLIC_STEP_TYPES)[number];

export const FUNNEL_VIEW_STATUSES = ["active", "completed", "disqualified"] as const;
export type FunnelViewStatus = (typeof FUNNEL_VIEW_STATUSES)[number];

export type FunnelBrandTheme = {
  primaryColor: string;
  accentColor: string;
  logoUrl?: string;
  fontFamily?: "inter" | "system";
};

export type FunnelBrandView = {
  displayName: string;
  legalEntityName: string;
  theme: FunnelBrandTheme;
  privacyPolicyUrl: string;
  termsUrl: string;
};

/** Allowlisted copy fields. A campaign variant may change only these. */
export type FunnelPresentationCopy = {
  headline: string;
  subheadline?: string;
  heroImageUrl?: string;
  offerBullets?: string[];
};

export type FunnelChoiceOption = { value: string; label: string };

export type FunnelContactFieldView = {
  name: string;
  label: string;
  inputMode: string;
  autocomplete: string;
  maxLength: number;
  type: "text" | "email" | "tel";
};

export type FunnelConsentView = {
  disclosureText: string;
  disclosureVersionKey: string;
  disclosureTextHash: string;
  submitButtonLabel: string;
};

export type FunnelStepViewStep = {
  key: string;
  type: FunnelPublicStepType;
  prompt: string;
  helpText?: string;
  options?: FunnelChoiceOption[];
  fields?: FunnelContactFieldView[];
  /** The visitor's own prior answer, only when navigating back to a step. */
  prefill?: Record<string, string>;
  consent?: FunnelConsentView;
};

export type FunnelViewError = { field: string; message: string };

export type FunnelOutcomeView = { headline: string; body: string };

export type FunnelStepView = {
  status: FunnelViewStatus;
  revision: number;
  brand: FunnelBrandView;
  presentation: FunnelPresentationCopy;
  progress: { percent: number };
  canGoBack: boolean;
  step?: FunnelStepViewStep;
  errors?: FunnelViewError[];
  outcome?: FunnelOutcomeView;
};

/** Response of `POST /sessions`. `sessionToken` is present only for a newly minted session. */
export type FunnelSessionResponse = {
  sessionToken?: string;
  expiresAt?: string;
  resumed?: boolean;
  view: FunnelStepView;
};

const VIEW_KEYS = new Set([
  "status",
  "revision",
  "brand",
  "presentation",
  "progress",
  "canGoBack",
  "step",
  "errors",
  "outcome",
]);
const STEP_KEYS = new Set([
  "key",
  "type",
  "prompt",
  "helpText",
  "options",
  "fields",
  "prefill",
  "consent",
]);
const BRAND_KEYS = new Set(["displayName", "legalEntityName", "theme", "privacyPolicyUrl", "termsUrl"]);
const PRESENTATION_KEYS = new Set(["headline", "subheadline", "heroImageUrl", "offerBullets"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

function isString(value: unknown): value is string {
  return typeof value === "string";
}

/**
 * Structural guard for an engine response. Rejects unknown keys at the view,
 * brand, presentation, and step levels, so a server regression that starts
 * returning private configuration fails closed in the renderer instead of
 * reaching the page.
 */
export function isFunnelStepView(value: unknown): value is FunnelStepView {
  if (!isRecord(value) || !onlyKeys(value, VIEW_KEYS)) return false;
  if (!FUNNEL_VIEW_STATUSES.includes(value.status as FunnelViewStatus)) return false;
  if (typeof value.revision !== "number" || !Number.isInteger(value.revision)) return false;
  if (typeof value.canGoBack !== "boolean") return false;

  const brand = value.brand;
  if (!isRecord(brand) || !onlyKeys(brand, BRAND_KEYS)) return false;
  if (!isString(brand.displayName) || !isString(brand.legalEntityName)) return false;
  if (!isString(brand.privacyPolicyUrl) || !isString(brand.termsUrl)) return false;
  if (!isRecord(brand.theme)) return false;

  const presentation = value.presentation;
  if (!isRecord(presentation) || !onlyKeys(presentation, PRESENTATION_KEYS)) return false;
  if (!isString(presentation.headline)) return false;

  const progress = value.progress;
  if (!isRecord(progress) || typeof progress.percent !== "number") return false;

  if (value.step !== undefined) {
    const step = value.step;
    if (!isRecord(step) || !onlyKeys(step, STEP_KEYS)) return false;
    if (!isString(step.key) || !isString(step.prompt)) return false;
    if (!FUNNEL_PUBLIC_STEP_TYPES.includes(step.type as FunnelPublicStepType)) return false;
  }
  if (value.outcome !== undefined) {
    const outcome = value.outcome;
    if (!isRecord(outcome) || !isString(outcome.headline) || !isString(outcome.body)) return false;
  }
  if (value.errors !== undefined) {
    if (!Array.isArray(value.errors)) return false;
    for (const error of value.errors) {
      if (!isRecord(error) || !isString(error.field) || !isString(error.message)) return false;
    }
  }
  return true;
}

export function isFunnelSessionResponse(value: unknown): value is FunnelSessionResponse {
  if (!isRecord(value)) return false;
  if (!onlyKeys(value, new Set(["sessionToken", "expiresAt", "resumed", "view"]))) return false;
  if (value.sessionToken !== undefined && !isString(value.sessionToken)) return false;
  if (value.expiresAt !== undefined && !isString(value.expiresAt)) return false;
  return isFunnelStepView(value.view);
}
