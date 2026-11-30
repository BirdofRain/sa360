/**
 * Aged Vet Leads landing copy contract (`landing_content_v1`).
 *
 * Structured plain-text fields for the public `/get-started` page.
 * Brand colors, layout, icons, CTA destinations, and the lead-request
 * configurator stay in code. This module does not accept HTML, script,
 * or URL fields.
 *
 * B03 can import the type, defaults, field catalog, and validator.
 * Funnel settings and scheduling URLs are not part of this contract.
 */

export const LANDING_CONTENT_CONTRACT_VERSION = "landing_content_v1" as const;

export const AGED_VET_LANDING_PAGE_KEY = "aged-vet-leads" as const;

export const LANDING_CONTENT_REVISION_CAP = 25;

const LIMIT = {
  id: 41,
  eyebrow: 48,
  headline: 140,
  body: 500,
  cta: 64,
  proof: 80,
  statLabel: 24,
  statValue: 24,
  bullet: 160,
  footer: 180,
  faqQuestion: 140,
  faqAnswer: 500,
  quote: 400,
  name: 80,
  role: 80,
  note: 200,
} as const;

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;

export type LandingContentIssue = {
  path: string;
  message: string;
};

export type LandingProofPoint = { id: string; text: string };
export type LandingStat = { id: string; label: string; value: string };
export type LandingStep = { id: string; title: string; body: string };
export type LandingBullet = { id: string; text: string };
export type LandingFaqItem = { id: string; question: string; answer: string };
export type LandingTestimonial = { id: string; quote: string; name: string; role: string };

export type LandingSectionVisibility = {
  heroProof: boolean;
  aside: boolean;
  preview: boolean;
  howItWorks: boolean;
  getStarted: boolean;
  faq: boolean;
  testimonials: boolean;
};

export type AgedVetLandingContent = {
  brandName: string;
  brandTagline: string;
  headerPreviewLabel: string;
  headerHowItWorksLabel: string;
  headerPrimaryCtaLabel: string;
  headerSecondaryCtaLabel: string;
  heroEyebrow: string;
  heroHeadline: string;
  heroSubheading: string;
  heroPrimaryCtaLabel: string;
  heroSecondaryCtaLabel: string;
  proofPoints: LandingProofPoint[];
  asideEyebrow: string;
  asideHeadline: string;
  asideBody: string;
  stats: LandingStat[];
  previewEyebrow: string;
  previewHeadline: string;
  previewDescription: string;
  previewTicketTitle: string;
  previewContinueCtaLabel: string;
  howItWorksEyebrow: string;
  howItWorksHeadline: string;
  steps: LandingStep[];
  inviteHeadline: string;
  inviteBody: string;
  invitePrimaryCtaLabel: string;
  inviteSecondaryCtaLabel: string;
  accountHeadline: string;
  accountBody: string;
  accountBullets: LandingBullet[];
  accountPrimaryCtaLabel: string;
  accountSecondaryCtaLabel: string;
  footerPrimary: string;
  footerSecondary: string;
  faqEyebrow: string;
  faqHeadline: string;
  faqItems: LandingFaqItem[];
  testimonialsEyebrow: string;
  testimonialsHeadline: string;
  testimonials: LandingTestimonial[];
  sections: LandingSectionVisibility;
};

export type LandingContentRevisionSource = "publish" | "rollback";

export type LandingContentRevision = {
  revision: number;
  publishedAt: string;
  publishedBy: string;
  note: string;
  source: LandingContentRevisionSource;
  rolledBackFrom: number | null;
  content: AgedVetLandingContent;
};

export type LandingFieldKind = "text" | "body" | "cta" | "list" | "visibility";

export type LandingEditableField = {
  path: string;
  group: string;
  label: string;
  kind: LandingFieldKind;
  maxLength?: number;
  maxItems?: number;
};

/** Copy Matt can change. Destinations, color, and layout are absent on purpose. */
export const AGED_VET_LANDING_EDITABLE_FIELDS: readonly LandingEditableField[] = [
  { path: "brandName", group: "Brand", label: "Brand name", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "brandTagline", group: "Brand", label: "Brand tagline", kind: "text", maxLength: LIMIT.headline },
  { path: "headerPreviewLabel", group: "Header", label: "Preview link", kind: "cta", maxLength: LIMIT.cta },
  { path: "headerHowItWorksLabel", group: "Header", label: "How it works link", kind: "cta", maxLength: LIMIT.cta },
  { path: "headerPrimaryCtaLabel", group: "Header", label: "Header primary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "headerSecondaryCtaLabel", group: "Header", label: "Header secondary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "heroEyebrow", group: "Hero", label: "Hero eyebrow", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "heroHeadline", group: "Hero", label: "Hero headline", kind: "text", maxLength: LIMIT.headline },
  { path: "heroSubheading", group: "Hero", label: "Hero subheading", kind: "body", maxLength: LIMIT.body },
  { path: "heroPrimaryCtaLabel", group: "Hero", label: "Hero primary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "heroSecondaryCtaLabel", group: "Hero", label: "Hero secondary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "proofPoints", group: "Hero", label: "Proof points", kind: "list", maxItems: 3 },
  { path: "asideEyebrow", group: "Aside", label: "Aside eyebrow", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "asideHeadline", group: "Aside", label: "Aside headline", kind: "text", maxLength: LIMIT.headline },
  { path: "asideBody", group: "Aside", label: "Aside body", kind: "body", maxLength: LIMIT.body },
  { path: "stats", group: "Aside", label: "Aside stats", kind: "list", maxItems: 3 },
  { path: "previewEyebrow", group: "Preview", label: "Preview eyebrow", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "previewHeadline", group: "Preview", label: "Preview headline", kind: "text", maxLength: LIMIT.headline },
  { path: "previewDescription", group: "Preview", label: "Preview description", kind: "body", maxLength: LIMIT.body },
  { path: "previewTicketTitle", group: "Preview", label: "Request ticket title", kind: "text", maxLength: LIMIT.headline },
  { path: "previewContinueCtaLabel", group: "Preview", label: "Continue CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "howItWorksEyebrow", group: "How it works", label: "Path eyebrow", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "howItWorksHeadline", group: "How it works", label: "Path headline", kind: "text", maxLength: LIMIT.headline },
  { path: "steps", group: "How it works", label: "Steps", kind: "list", maxItems: 6 },
  { path: "inviteHeadline", group: "Get started", label: "Invite headline", kind: "text", maxLength: LIMIT.headline },
  { path: "inviteBody", group: "Get started", label: "Invite body", kind: "body", maxLength: LIMIT.body },
  { path: "invitePrimaryCtaLabel", group: "Get started", label: "Invite primary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "inviteSecondaryCtaLabel", group: "Get started", label: "Invite secondary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "accountHeadline", group: "Get started", label: "Account headline", kind: "text", maxLength: LIMIT.headline },
  { path: "accountBody", group: "Get started", label: "Account body", kind: "body", maxLength: LIMIT.body },
  { path: "accountBullets", group: "Get started", label: "Account bullets", kind: "list", maxItems: 4 },
  { path: "accountPrimaryCtaLabel", group: "Get started", label: "Account primary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "accountSecondaryCtaLabel", group: "Get started", label: "Account secondary CTA", kind: "cta", maxLength: LIMIT.cta },
  { path: "footerPrimary", group: "Footer", label: "Footer primary", kind: "text", maxLength: LIMIT.footer },
  { path: "footerSecondary", group: "Footer", label: "Footer secondary", kind: "text", maxLength: LIMIT.footer },
  { path: "faqEyebrow", group: "FAQ", label: "FAQ eyebrow", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "faqHeadline", group: "FAQ", label: "FAQ headline", kind: "text", maxLength: LIMIT.headline },
  { path: "faqItems", group: "FAQ", label: "FAQ items", kind: "list", maxItems: 8 },
  { path: "testimonialsEyebrow", group: "Testimonials", label: "Testimonials eyebrow", kind: "text", maxLength: LIMIT.eyebrow },
  { path: "testimonialsHeadline", group: "Testimonials", label: "Testimonials headline", kind: "text", maxLength: LIMIT.headline },
  { path: "testimonials", group: "Testimonials", label: "Testimonials", kind: "list", maxItems: 6 },
  { path: "sections.heroProof", group: "Visibility", label: "Hero proof points", kind: "visibility" },
  { path: "sections.aside", group: "Visibility", label: "Aside card", kind: "visibility" },
  { path: "sections.preview", group: "Visibility", label: "Request preview", kind: "visibility" },
  { path: "sections.howItWorks", group: "Visibility", label: "How it works", kind: "visibility" },
  { path: "sections.getStarted", group: "Visibility", label: "Get started", kind: "visibility" },
  { path: "sections.faq", group: "Visibility", label: "FAQ", kind: "visibility" },
  { path: "sections.testimonials", group: "Visibility", label: "Testimonials", kind: "visibility" },
];

/** Stays in the React components. Editors cannot change these. */
export const AGED_VET_LANDING_LOCKED = [
  "colors",
  "typography",
  "spacing",
  "icons",
  "section layout",
  "CTA destinations",
  "state list",
  "quantity presets",
  "freshness options",
  "request ticket charge copy",
] as const;

/**
 * The copy shipped in the landing components. An empty store renders this.
 * FAQ and testimonials exist in the contract and stay hidden.
 */
export const AGED_VET_LANDING_DEFAULTS: AgedVetLandingContent = {
  brandName: "Aged Vet Leads",
  brandTagline: "Veteran leads for insurance agents",
  headerPreviewLabel: "Build a request",
  headerHowItWorksLabel: "How it works",
  headerPrimaryCtaLabel: "Get started",
  headerSecondaryCtaLabel: "Sign in",
  heroEyebrow: "For insurance agents",
  heroHeadline: "Veteran leads, built for agents who actually work them.",
  heroSubheading:
    "Aged Vet Leads is a focused Veteran-lead desk — not a generic funnel page and not an admin console. Choose states, quantity, and freshness, then submit a request from your account. Payment stays with our team. Delivery stays in your portal.",
  heroPrimaryCtaLabel: "Get started",
  heroSecondaryCtaLabel: "Sign in",
  proofPoints: [
    { id: "proof-veteran", text: "Veteran-only inventory" },
    { id: "proof-states", text: "State-level targeting" },
    { id: "proof-review", text: "Reviewed before release" },
  ],
  asideEyebrow: "Built for the close",
  asideHeadline: "Exclusive Veteran conversations, not leftover mixed traffic.",
  asideBody:
    "Preview a request in seconds. Submit it after you sign in. Your order stays visible while we confirm payment, approve, and release delivery into the same account.",
  stats: [
    { id: "stat-niche", label: "Niche", value: "Veteran" },
    { id: "stat-buyer", label: "Buyer", value: "Agents" },
    { id: "stat-checkout", label: "Checkout", value: "Manual" },
  ],
  previewEyebrow: "Interactive preview",
  previewHeadline: "Configure a Veteran lead request",
  previewDescription:
    "Same choices you will use in your account: states, quantity, and freshness / age bucket. This preview does not place an order.",
  previewTicketTitle: "Veteran lead request",
  previewContinueCtaLabel: "Sign in to submit this request",
  howItWorksEyebrow: "The path",
  howItWorksHeadline: "From public page to released delivery",
  steps: [
    {
      id: "step-1",
      title: "Get started",
      body: "Create an account, then preview states, quantity, and freshness. Nothing is billed from this page.",
    },
    {
      id: "step-2",
      title: "Open your account",
      body: "New agents create a login here. Invited agents set a password from the invite link, then sign in.",
    },
    {
      id: "step-3",
      title: "Configure & submit",
      body: "In your account, submit a Veteran lead request. It lands as submitted — not live fulfillment.",
    },
    {
      id: "step-4",
      title: "We confirm payment",
      body: "Alex reviews the request and confirms payment outside this site, then approves the order.",
    },
    {
      id: "step-5",
      title: "Track delivery",
      body: "Return to your account to watch status and receive released leads when the package is approved.",
    },
  ],
  inviteHeadline: "Already have an invite?",
  inviteBody:
    "Sign in with the email on your invite. If you still need to set a password, open the invite link you were sent — it starts at /portal/invite.",
  invitePrimaryCtaLabel: "Sign in",
  inviteSecondaryCtaLabel: "I have an invite",
  accountHeadline: "Need an account?",
  accountBody:
    "Create an account with your work email. You will finish a short setup, then continue into your portal to submit a Veteran lead request. Payment confirmation and approval still stay with our team — this does not charge a card or start fulfillment.",
  accountBullets: [
    { id: "bullet-1", text: "No card form and no self-serve checkout on this page" },
    { id: "bullet-2", text: "Submitted orders wait for payment confirmation and approval" },
    { id: "bullet-3", text: "Released delivery shows up in your account — not a separate system" },
  ],
  accountPrimaryCtaLabel: "Create account",
  accountSecondaryCtaLabel: "Preview a Veteran request first",
  footerPrimary: "Aged Vet Leads · Veteran inventory for licensed insurance agents",
  footerSecondary: "Orders are requests. Payment is confirmed by our team before fulfillment starts.",
  faqEyebrow: "Questions",
  faqHeadline: "Common questions",
  faqItems: [],
  testimonialsEyebrow: "Agents",
  testimonialsHeadline: "What agents say",
  testimonials: [],
  sections: {
    heroProof: true,
    aside: true,
    preview: true,
    howItWorks: true,
    getStarted: true,
    faq: false,
    testimonials: false,
  },
};

export function cloneAgedVetLandingContent(content: AgedVetLandingContent = AGED_VET_LANDING_DEFAULTS): AgedVetLandingContent {
  return structuredClone(content);
}

export type LandingContentValidation =
  | { ok: true; content: AgedVetLandingContent }
  | { ok: false; issues: LandingContentIssue[] };

const ISSUE_CAP = 40;

function pushIssue(issues: LandingContentIssue[], path: string, message: string): void {
  if (issues.length >= ISSUE_CAP) return;
  issues.push({ path, message });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function plainText(
  value: unknown,
  path: string,
  bounds: { min: number; max: number },
  issues: LandingContentIssue[]
): string {
  if (typeof value !== "string") {
    pushIssue(issues, path, "Enter plain text.");
    return "";
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    pushIssue(issues, path, "Control characters are not allowed.");
  }
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length < bounds.min) {
    pushIssue(issues, path, bounds.min <= 1 ? "This field is required." : `Enter at least ${bounds.min} characters.`);
  }
  if (text.length > bounds.max) {
    pushIssue(issues, path, `Use at most ${bounds.max} characters.`);
  }
  if (/[<>]/.test(text) || /&(?:lt|gt|amp|#)/i.test(text)) {
    pushIssue(issues, path, "HTML is not allowed. Use plain text.");
  }
  if (/(?:javascript|data|vbscript)\s*:/i.test(text)) {
    pushIssue(issues, path, "Unsafe URLs are not allowed.");
  }
  return text;
}

function readId(
  record: Record<string, unknown>,
  path: string,
  seen: Set<string>,
  issues: LandingContentIssue[]
): string {
  const id = plainText(record.id, `${path}.id`, { min: 1, max: LIMIT.id }, issues);
  if (id && !ID_RE.test(id)) pushIssue(issues, `${path}.id`, "Use a short lowercase id.");
  if (id && seen.has(id)) pushIssue(issues, `${path}.id`, "Ids must be unique in this list.");
  if (id) seen.add(id);
  return id;
}

function readBool(value: unknown, path: string, issues: LandingContentIssue[]): boolean {
  if (typeof value !== "boolean") {
    pushIssue(issues, path, "Choose show or hide.");
    return false;
  }
  return value;
}

export type LandingNoteValidation =
  | { ok: true; note: string }
  | { ok: false; issues: LandingContentIssue[] };

export function validateLandingNote(value: unknown): LandingNoteValidation {
  const issues: LandingContentIssue[] = [];
  if (value === undefined || value === null || value === "") return { ok: true, note: "" };
  const note = plainText(value, "note", { min: 0, max: LIMIT.note }, issues);
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, note };
}

export function validateAgedVetLandingContent(value: unknown): LandingContentValidation {
  const issues: LandingContentIssue[] = [];
  if (!isRecord(value)) {
    return { ok: false, issues: [{ path: "", message: "Content must be an object." }] };
  }

  const text = (key: string, bounds: { min: number; max: number }) => plainText(value[key], key, bounds, issues);

  const brandName = text("brandName", { min: 1, max: LIMIT.eyebrow });
  const brandTagline = text("brandTagline", { min: 1, max: LIMIT.headline });
  const headerPreviewLabel = text("headerPreviewLabel", { min: 1, max: LIMIT.cta });
  const headerHowItWorksLabel = text("headerHowItWorksLabel", { min: 1, max: LIMIT.cta });
  const headerPrimaryCtaLabel = text("headerPrimaryCtaLabel", { min: 1, max: LIMIT.cta });
  const headerSecondaryCtaLabel = text("headerSecondaryCtaLabel", { min: 1, max: LIMIT.cta });
  const heroEyebrow = text("heroEyebrow", { min: 1, max: LIMIT.eyebrow });
  const heroHeadline = text("heroHeadline", { min: 1, max: LIMIT.headline });
  const heroSubheading = text("heroSubheading", { min: 1, max: LIMIT.body });
  const heroPrimaryCtaLabel = text("heroPrimaryCtaLabel", { min: 1, max: LIMIT.cta });
  const heroSecondaryCtaLabel = text("heroSecondaryCtaLabel", { min: 1, max: LIMIT.cta });
  const asideEyebrow = text("asideEyebrow", { min: 1, max: LIMIT.eyebrow });
  const asideHeadline = text("asideHeadline", { min: 1, max: LIMIT.headline });
  const asideBody = text("asideBody", { min: 1, max: LIMIT.body });
  const previewEyebrow = text("previewEyebrow", { min: 1, max: LIMIT.eyebrow });
  const previewHeadline = text("previewHeadline", { min: 1, max: LIMIT.headline });
  const previewDescription = text("previewDescription", { min: 1, max: LIMIT.body });
  const previewTicketTitle = text("previewTicketTitle", { min: 1, max: LIMIT.headline });
  const previewContinueCtaLabel = text("previewContinueCtaLabel", { min: 1, max: LIMIT.cta });
  const howItWorksEyebrow = text("howItWorksEyebrow", { min: 1, max: LIMIT.eyebrow });
  const howItWorksHeadline = text("howItWorksHeadline", { min: 1, max: LIMIT.headline });
  const inviteHeadline = text("inviteHeadline", { min: 1, max: LIMIT.headline });
  const inviteBody = text("inviteBody", { min: 1, max: LIMIT.body });
  const invitePrimaryCtaLabel = text("invitePrimaryCtaLabel", { min: 1, max: LIMIT.cta });
  const inviteSecondaryCtaLabel = text("inviteSecondaryCtaLabel", { min: 1, max: LIMIT.cta });
  const accountHeadline = text("accountHeadline", { min: 1, max: LIMIT.headline });
  const accountBody = text("accountBody", { min: 1, max: LIMIT.body });
  const accountPrimaryCtaLabel = text("accountPrimaryCtaLabel", { min: 1, max: LIMIT.cta });
  const accountSecondaryCtaLabel = text("accountSecondaryCtaLabel", { min: 1, max: LIMIT.cta });
  const footerPrimary = text("footerPrimary", { min: 1, max: LIMIT.footer });
  const footerSecondary = text("footerSecondary", { min: 1, max: LIMIT.footer });
  const faqEyebrow = text("faqEyebrow", { min: 1, max: LIMIT.eyebrow });
  const faqHeadline = text("faqHeadline", { min: 1, max: LIMIT.headline });
  const testimonialsEyebrow = text("testimonialsEyebrow", { min: 1, max: LIMIT.eyebrow });
  const testimonialsHeadline = text("testimonialsHeadline", { min: 1, max: LIMIT.headline });

  const proofSeen = new Set<string>();
  const proofPoints = readFixedObjects(value.proofPoints, "proofPoints", 3, 3, issues, (item, path) => {
    if (!isRecord(item)) {
      pushIssue(issues, path, "Expected an object.");
      return null;
    }
    return { id: readId(item, path, proofSeen, issues), text: plainText(item.text, `${path}.text`, { min: 1, max: LIMIT.proof }, issues) };
  });

  const statSeen = new Set<string>();
  const stats = readFixedObjects(value.stats, "stats", 3, 3, issues, (item, path) => {
    if (!isRecord(item)) {
      pushIssue(issues, path, "Expected an object.");
      return null;
    }
    return {
      id: readId(item, path, statSeen, issues),
      label: plainText(item.label, `${path}.label`, { min: 1, max: LIMIT.statLabel }, issues),
      value: plainText(item.value, `${path}.value`, { min: 1, max: LIMIT.statValue }, issues),
    };
  });

  const stepSeen = new Set<string>();
  const steps = readFixedObjects(value.steps, "steps", 3, 6, issues, (item, path) => {
    if (!isRecord(item)) {
      pushIssue(issues, path, "Expected an object.");
      return null;
    }
    return {
      id: readId(item, path, stepSeen, issues),
      title: plainText(item.title, `${path}.title`, { min: 1, max: LIMIT.headline }, issues),
      body: plainText(item.body, `${path}.body`, { min: 1, max: LIMIT.body }, issues),
    };
  });

  const bulletSeen = new Set<string>();
  const accountBullets = readFixedObjects(value.accountBullets, "accountBullets", 1, 4, issues, (item, path) => {
    if (!isRecord(item)) {
      pushIssue(issues, path, "Expected an object.");
      return null;
    }
    return {
      id: readId(item, path, bulletSeen, issues),
      text: plainText(item.text, `${path}.text`, { min: 1, max: LIMIT.bullet }, issues),
    };
  });

  const faqSeen = new Set<string>();
  const faqItems = readFixedObjects(value.faqItems, "faqItems", 0, 8, issues, (item, path) => {
    if (!isRecord(item)) {
      pushIssue(issues, path, "Expected an object.");
      return null;
    }
    return {
      id: readId(item, path, faqSeen, issues),
      question: plainText(item.question, `${path}.question`, { min: 1, max: LIMIT.faqQuestion }, issues),
      answer: plainText(item.answer, `${path}.answer`, { min: 1, max: LIMIT.faqAnswer }, issues),
    };
  });

  const quoteSeen = new Set<string>();
  const testimonials = readFixedObjects(value.testimonials, "testimonials", 0, 6, issues, (item, path) => {
    if (!isRecord(item)) {
      pushIssue(issues, path, "Expected an object.");
      return null;
    }
    return {
      id: readId(item, path, quoteSeen, issues),
      quote: plainText(item.quote, `${path}.quote`, { min: 1, max: LIMIT.quote }, issues),
      name: plainText(item.name, `${path}.name`, { min: 1, max: LIMIT.name }, issues),
      role: plainText(item.role, `${path}.role`, { min: 0, max: LIMIT.role }, issues),
    };
  });

  const sectionsInput = value.sections;
  const sections: LandingSectionVisibility = isRecord(sectionsInput)
    ? {
        heroProof: readBool(sectionsInput.heroProof, "sections.heroProof", issues),
        aside: readBool(sectionsInput.aside, "sections.aside", issues),
        preview: readBool(sectionsInput.preview, "sections.preview", issues),
        howItWorks: readBool(sectionsInput.howItWorks, "sections.howItWorks", issues),
        getStarted: readBool(sectionsInput.getStarted, "sections.getStarted", issues),
        faq: readBool(sectionsInput.faq, "sections.faq", issues),
        testimonials: readBool(sectionsInput.testimonials, "sections.testimonials", issues),
      }
    : {
        heroProof: false,
        aside: false,
        preview: false,
        howItWorks: false,
        getStarted: false,
        faq: false,
        testimonials: false,
      };
  if (!isRecord(sectionsInput)) pushIssue(issues, "sections", "Choose which sections are visible.");
  if (sections.faq && faqItems.length < 1) pushIssue(issues, "faqItems", "Add at least one question before showing the FAQ.");
  if (sections.testimonials && testimonials.length < 1) {
    pushIssue(issues, "testimonials", "Add at least one testimonial before showing that section.");
  }

  if (issues.length > 0) return { ok: false, issues };

  const content: AgedVetLandingContent = {
    brandName,
    brandTagline,
    headerPreviewLabel,
    headerHowItWorksLabel,
    headerPrimaryCtaLabel,
    headerSecondaryCtaLabel,
    heroEyebrow,
    heroHeadline,
    heroSubheading,
    heroPrimaryCtaLabel,
    heroSecondaryCtaLabel,
    proofPoints: proofPoints as LandingProofPoint[],
    asideEyebrow,
    asideHeadline,
    asideBody,
    stats: stats as LandingStat[],
    previewEyebrow,
    previewHeadline,
    previewDescription,
    previewTicketTitle,
    previewContinueCtaLabel,
    howItWorksEyebrow,
    howItWorksHeadline,
    steps: steps as LandingStep[],
    inviteHeadline,
    inviteBody,
    invitePrimaryCtaLabel,
    inviteSecondaryCtaLabel,
    accountHeadline,
    accountBody,
    accountBullets: accountBullets as LandingBullet[],
    accountPrimaryCtaLabel,
    accountSecondaryCtaLabel,
    footerPrimary,
    footerSecondary,
    faqEyebrow,
    faqHeadline,
    faqItems: faqItems as LandingFaqItem[],
    testimonialsEyebrow,
    testimonialsHeadline,
    testimonials: testimonials as LandingTestimonial[],
    sections,
  };
  return { ok: true, content };
}

function readFixedObjects<T>(
  value: unknown,
  path: string,
  min: number,
  max: number,
  issues: LandingContentIssue[],
  readItem: (item: unknown, path: string) => T | null
): T[] {
  if (!Array.isArray(value)) {
    pushIssue(issues, path, "Expected a list.");
    return [];
  }
  if (value.length < min || value.length > max) {
    pushIssue(issues, path, min === max ? `Use exactly ${min} items.` : `Use ${min} to ${max} items.`);
  }
  const items: T[] = [];
  for (let index = 0; index < value.length && index < max + 1; index += 1) {
    const item = readItem(value[index], `${path}.${index}`);
    if (item) items.push(item);
  }
  return items;
}

export function landingContentEquals(left: AgedVetLandingContent, right: AgedVetLandingContent): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
