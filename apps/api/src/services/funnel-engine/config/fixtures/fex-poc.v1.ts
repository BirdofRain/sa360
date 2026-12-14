import type {
  FunnelBrandConfig,
  FunnelConfig,
  FunnelDefinition,
} from "../funnel-config.schema.js";

/**
 * SYNTHETIC final-expense funnel `fex-poc` v1 for the Phase 1 local proof of
 * concept. Every brand name, domain, ZIP, disclosure sentence, and campaign
 * identifier here is invented. All campaign identifiers use the `syn_` prefix
 * so they cannot be mistaken for real Meta IDs (Phase 0 section 6.5.5).
 *
 * This file is server-side only. It must never be imported from
 * `packages/shared` or from `apps/admin-coc`.
 */

export const SYNTHETIC_BRAND_KEY = "demo-senior-benefits";
export const SYNTHETIC_FUNNEL_KEY = "fex-poc";
export const SYNTHETIC_FUNNEL_VERSION = 1;
export const SYNTHETIC_DISCLOSURE_VERSION_KEY = "synthetic-fex-poc-consent-v1";

export const SYNTHETIC_BRAND: FunnelBrandConfig = {
  brandKey: SYNTHETIC_BRAND_KEY,
  displayName: "Demo Senior Benefits",
  legalEntityName: "Demo Senior Benefits LLC (synthetic)",
  privacyPolicyUrl: "/funnel/fex-poc/legal/privacy",
  termsUrl: "/funnel/fex-poc/legal/terms",
  theme: { primaryColor: "#1f4e79", accentColor: "#b8641a", fontFamily: "system" },
  domains: [
    { hostname: "fex-demo.localhost", defaultFunnelKey: SYNTHETIC_FUNNEL_KEY, status: "active" },
    { hostname: "localhost", defaultFunnelKey: SYNTHETIC_FUNNEL_KEY, status: "active" },
    { hostname: "127.0.0.1", defaultFunnelKey: SYNTHETIC_FUNNEL_KEY, status: "active" },
  ],
};

export const SYNTHETIC_DEFINITION: FunnelDefinition = {
  funnelKey: SYNTHETIC_FUNNEL_KEY,
  brandKey: SYNTHETIC_BRAND_KEY,
  leadTypeKey: "final_expense_web_form",
  status: "active",
  publishedVersion: SYNTHETIC_FUNNEL_VERSION,
};

export const SYNTHETIC_FEX_CONFIG_V1: FunnelConfig = {
  schemaVersion: 1,
  entryStepKey: "zip",
  sessionTtlHours: 72,
  presentation: {
    default: {
      headline: "Final expense coverage, explained simply",
      subheadline: "Answer a few quick questions to see options for you and your family.",
      offerBullets: ["No exam required to get started", "Takes about two minutes", "No obligation"],
    },
    variants: [
      {
        variantKey: "burial-cost",
        match: { campaign_id: "syn_cmp_fex_burial_01" },
        copy: {
          headline: "Help cover the cost of a funeral so your family does not have to",
          subheadline: "See final expense options built around burial and funeral costs.",
          offerBullets: ["Plans for funeral and burial costs", "Takes about two minutes", "No obligation"],
        },
      },
      {
        variantKey: "family-protection",
        match: { ad_id: "syn_ad_fex_family_v2" },
        copy: {
          headline: "Protect your family from unexpected final expenses",
          subheadline: "See options designed to leave your loved ones with fewer bills.",
        },
      },
      {
        variantKey: "adset-eighties",
        match: { adset_id: "syn_ads_fex_8085_02" },
        copy: {
          headline: "Coverage options for ages 80 to 85",
          subheadline: "Answer a few quick questions to see what is available.",
        },
      },
      {
        variantKey: "senior-savings",
        match: { utm_campaign: "syn_fex_savings" },
        copy: {
          headline: "Compare final expense options for seniors",
        },
      },
    ],
  },
  consent: {
    disclosureVersionKey: SYNTHETIC_DISCLOSURE_VERSION_KEY,
    submitButtonLabel: "Submit my request",
    sellerNames: ["Demo Insurance Partner A (synthetic)"],
    completion: {
      headline: "Request received (demo)",
      body: "This is a local demonstration. No real request was sent, no one will contact you, and nothing was saved.",
    },
    disclosureTemplate:
      "SYNTHETIC, NOT FOR PRODUCTION. By checking this box and selecting the button below, I agree that {{legalEntity}} " +
      "({{brand}}) and {{sellers}} may contact me by phone, text message, or email about final expense insurance options, " +
      "including with automated technology, at the number and email I provided. Consent is not a condition of any purchase. " +
      "Message and data rates may apply. This is placeholder text for a local demonstration and is not legal advice.",
  },
  disqualifications: {
    not_available: {
      headline: "We are not available in your area yet",
      body: "Our demo program is not offered in your state right now. You can go back and check a different ZIP code.",
    },
    age_outside_program: {
      headline: "This program is not a fit right now",
      body: "This demo program serves ages 50 to 85. You can go back and change your answer if it was entered by mistake.",
    },
  },
  steps: [
    {
      key: "zip",
      type: "zip",
      prompt: "What is your ZIP code?",
      helpText: "We use this to check availability in your area.",
      required: true,
      next: [{ when: { geo: "unavailable" }, then: { disqualify: "not_available" } }],
      defaultNext: { goto: "age_range" },
    },
    {
      key: "age_range",
      type: "single_choice",
      prompt: "What is your age range?",
      required: true,
      options: [
        { value: "under_50", label: "Under 50" },
        { value: "50-59", label: "50 to 59" },
        { value: "60-69", label: "60 to 69" },
        { value: "70-79", label: "70 to 79" },
        { value: "80-85", label: "80 to 85" },
        { value: "over_85", label: "Over 85" },
      ],
      next: [
        {
          when: { answer: "age_range", op: "in", value: ["under_50", "over_85"] },
          then: { disqualify: "age_outside_program" },
        },
      ],
      defaultNext: { goto: "coverage_objective" },
      leadMapping: { kind: "niche", field: "age_range" },
    },
    {
      key: "coverage_objective",
      type: "single_choice",
      prompt: "What is most important to you?",
      required: true,
      options: [
        { value: "burial_funeral", label: "Covering burial and funeral costs" },
        { value: "final_bills", label: "Paying final bills" },
        { value: "leave_money", label: "Leaving money to my family" },
        { value: "replace_existing", label: "Replacing coverage I already have" },
      ],
      next: [
        {
          when: { answer: "coverage_objective", op: "eq", value: "replace_existing" },
          then: { goto: "existing_coverage" },
        },
      ],
      defaultNext: { goto: "coverage_amount" },
      leadMapping: { kind: "niche", field: "coverage_objective" },
    },
    {
      key: "existing_coverage",
      type: "single_choice",
      prompt: "What kind of coverage do you have now?",
      helpText: "This helps us show you relevant options.",
      required: true,
      options: [
        { value: "term_life", label: "Term life" },
        { value: "whole_life", label: "Whole or permanent life" },
        { value: "employer_group", label: "Through an employer or group" },
        { value: "other_policy", label: "Something else" },
      ],
      next: [],
      defaultNext: { goto: "coverage_amount" },
      leadMapping: { kind: "niche", field: "existing_coverage_type" },
    },
    {
      key: "coverage_amount",
      type: "single_choice",
      prompt: "How much coverage are you considering?",
      required: true,
      options: [
        { value: "5k_10k", label: "$5,000 to $10,000" },
        { value: "10k_15k", label: "$10,000 to $15,000" },
        { value: "15k_25k", label: "$15,000 to $25,000" },
        { value: "25k_plus", label: "$25,000 or more" },
        { value: "not_sure", label: "I am not sure yet" },
      ],
      next: [],
      defaultNext: { goto: "contact" },
      leadMapping: { kind: "coverage_amount" },
    },
    {
      key: "contact",
      type: "contact",
      prompt: "Where should we send your options?",
      helpText: "We only use this to follow up on your request.",
      required: true,
      fields: [
        {
          name: "firstName",
          label: "First name",
          type: "text",
          inputMode: "text",
          autocomplete: "given-name",
          maxLength: 60,
          validation: { pattern: "name", minLength: 1, maxLength: 60 },
        },
        {
          name: "lastName",
          label: "Last name",
          type: "text",
          inputMode: "text",
          autocomplete: "family-name",
          maxLength: 60,
          validation: { pattern: "name", minLength: 1, maxLength: 60 },
        },
        {
          name: "email",
          label: "Email address",
          type: "email",
          inputMode: "email",
          autocomplete: "email",
          maxLength: 254,
          validation: { pattern: "email", maxLength: 254 },
        },
        {
          name: "phone",
          label: "Mobile phone",
          type: "tel",
          inputMode: "tel",
          autocomplete: "tel-national",
          maxLength: 20,
          validation: { pattern: "us_phone" },
        },
      ],
      next: [],
      defaultNext: { goto: "consent" },
    },
    {
      key: "consent",
      type: "consent",
      prompt: "Review and submit",
      required: true,
      next: [],
      defaultNext: { complete: true },
    },
  ],
};

/** Synthetic ZIP fixtures used by the demo and the tests. They are not real coverage claims. */
export const SYNTHETIC_DEMO_ZIPS = {
  availableGeorgia: "30301",
  availableTexas: "75201",
  availableOhio: "43215",
  unavailableNewYork: "10001",
  unavailableCalifornia: "90001",
  unresolvable: "00000",
} as const;

export const SYNTHETIC_DEMO_QUERIES = {
  campaignMatch:
    "utm_source=facebook&utm_campaign=syn_fex_burial&campaign_id=syn_cmp_fex_burial_01&adset_id=syn_ads_fex_6079_01&ad_id=syn_ad_fex_burial_v1&placement=fb_feed&fbclid=syn_fbclid_0001",
  adOverride:
    "utm_source=facebook&utm_campaign=syn_fex_burial&campaign_id=syn_cmp_fex_burial_01&adset_id=syn_ads_fex_6079_01&ad_id=syn_ad_fex_family_v2&placement=fb_feed&fbclid=syn_fbclid_0001",
  unknownCampaign: "campaign_id=syn_cmp_unknown_99",
  unresolvedMacros: "campaign_id={{campaign.id}}&ad_id={{ad.id}}",
  fbclidOnly: "fbclid=syn_fbclid_0002",
} as const;
