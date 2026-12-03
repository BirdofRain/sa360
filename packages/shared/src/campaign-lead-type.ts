/**
 * Controlled campaign Lead Type catalog.
 *
 * The key is the stable value stored on a source. The label is the exact
 * display string Sheets, GHL, and other delivery writers should copy when a
 * resolved intake decision names that key. Changing a label here does not
 * rewrite a decision that was already stored.
 */

export const CAMPAIGN_LEAD_TYPE_KEYS = [
  "vet_web_form",
  "vet_mortgage_web_form",
  "mortgage_web_form",
  "final_expense_web_form",
  "nurse_web_form",
  "trucker_web_form",
  "health_web_form",
  "iul_web_form",
] as const;

export type CampaignLeadTypeKey = (typeof CAMPAIGN_LEAD_TYPE_KEYS)[number];

export const CAMPAIGN_LEAD_TYPE_LABELS: Record<CampaignLeadTypeKey, string> = {
  vet_web_form: "Vet Web Form",
  vet_mortgage_web_form: "Vet Mortgage Web Form",
  mortgage_web_form: "Mortgage Web Form",
  final_expense_web_form: "Final Expense Web Form",
  nurse_web_form: "Nurse Web Form",
  trucker_web_form: "Trucker Web Form",
  health_web_form: "Health Web Form",
  iul_web_form: "IUL Web Form",
};

/**
 * Niche a configured Lead Type classifies. Campaign keys are the client
 * profile catalog. Inventory keys are the intake/inventory strings already
 * used for that niche. Veteran Mortgage is not Veteran and not Mortgage.
 * Standard Final Expense is not Veteran.
 */
export type CampaignLeadTypeNiche = {
  campaignNicheKey: "VET" | "VET_MORTGAGE" | "MTG" | "FEX" | "NURSE" | "TRUCKER" | "HEALTH" | "IUL";
  inventoryNicheKey: string;
  nicheLabel: string;
};

export const CAMPAIGN_LEAD_TYPE_NICHES: Record<CampaignLeadTypeKey, CampaignLeadTypeNiche> = {
  vet_web_form: {
    campaignNicheKey: "VET",
    inventoryNicheKey: "vet_fex",
    nicheLabel: "Veteran",
  },
  vet_mortgage_web_form: {
    campaignNicheKey: "VET_MORTGAGE",
    inventoryNicheKey: "vet_mortgage",
    nicheLabel: "Veteran Mortgage",
  },
  mortgage_web_form: {
    campaignNicheKey: "MTG",
    inventoryNicheKey: "mortgage_protection",
    nicheLabel: "Mortgage Protection",
  },
  final_expense_web_form: {
    campaignNicheKey: "FEX",
    inventoryNicheKey: "final_expense",
    nicheLabel: "Final Expense",
  },
  nurse_web_form: {
    campaignNicheKey: "NURSE",
    inventoryNicheKey: "nurse_life",
    nicheLabel: "Nurse",
  },
  trucker_web_form: {
    campaignNicheKey: "TRUCKER",
    inventoryNicheKey: "trucker_life",
    nicheLabel: "Trucker",
  },
  health_web_form: {
    campaignNicheKey: "HEALTH",
    inventoryNicheKey: "health_insurance",
    nicheLabel: "Health",
  },
  iul_web_form: {
    campaignNicheKey: "IUL",
    inventoryNicheKey: "iul",
    nicheLabel: "IUL",
  },
};

export function campaignLeadTypeNiche(key: CampaignLeadTypeKey): CampaignLeadTypeNiche {
  return CAMPAIGN_LEAD_TYPE_NICHES[key];
}

export function isCampaignLeadTypeKey(value: string): value is CampaignLeadTypeKey {
  return (CAMPAIGN_LEAD_TYPE_KEYS as readonly string[]).includes(value);
}

export function campaignLeadTypeLabel(key: CampaignLeadTypeKey): string {
  return CAMPAIGN_LEAD_TYPE_LABELS[key];
}

/** Exact catalog label only. Case and spacing must match. */
export function campaignLeadTypeKeyFromLabel(label: string): CampaignLeadTypeKey | null {
  for (const key of CAMPAIGN_LEAD_TYPE_KEYS) {
    if (CAMPAIGN_LEAD_TYPE_LABELS[key] === label) return key;
  }
  return null;
}
