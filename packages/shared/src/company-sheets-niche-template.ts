import { CAMPAIGN_LEAD_TYPE_KEYS, campaignLeadTypeNiche, type CampaignLeadTypeNiche } from "./campaign-lead-type.js";
import { CLIENT_PROFILE_NICHE_OPTIONS } from "./client-profile-catalog.js";
import { canonicalizeCommerceNicheKey, normalizeCommerceNicheToken } from "./commerce-niches.js";
import { COMPANY_SHEETS_V3_COLUMNS } from "./company-sheets-column-template.js";

type NicheKey = CampaignLeadTypeNiche["campaignNicheKey"];

// The remaining v3 columns are common to every campaign, including delivery
// identity and reconciliation fields. Each template preserves their v3 order.
const fieldNiches: Readonly<Record<string, readonly NicheKey[]>> = {
  military_status: ["VET", "VET_MORTGAGE"],
  branch_of_service: ["VET", "VET_MORTGAGE"],
  disability_rating: ["VET", "VET_MORTGAGE"],
  healthcare_profession: ["NURSE"],
  rig_type: ["TRUCKER"],
  company_or_independent: ["TRUCKER"],
  homeowner: ["MTG", "VET_MORTGAGE"],
  house_type: ["MTG", "VET_MORTGAGE"],
};

export const COMPANY_SHEETS_NICHE_TEMPLATES = CAMPAIGN_LEAD_TYPE_KEYS.map((leadTypeKey) => {
  const { campaignNicheKey: nicheKey, inventoryNicheKey, nicheLabel: title } = campaignLeadTypeNiche(leadTypeKey);
  const indexes = COMPANY_SHEETS_V3_COLUMNS.flatMap((column, index) => {
    const allowed = fieldNiches[column.sourceField];
    return !allowed || allowed.includes(nicheKey) ? [index] : [];
  });
  const header = indexes.map((index) => COMPANY_SHEETS_V3_COLUMNS[index]!.header);
  return { nicheKey, title, schemaVersion: `company_sheets_niche_${nicheKey.toLowerCase()}_v1`, header, indexes, inventoryNicheKey };
});

export function companySheetsNicheTemplate(nicheKey: string | null | undefined) {
  if (!nicheKey) return null;
  const token = canonicalizeCommerceNicheKey(nicheKey) ?? normalizeCommerceNicheToken(nicheKey);
  const profileOption = CLIENT_PROFILE_NICHE_OPTIONS.find(({ label }) => normalizeCommerceNicheToken(label) === token);
  return COMPANY_SHEETS_NICHE_TEMPLATES.find((template) =>
    template.nicheKey === profileOption?.value ||
    template.nicheKey.toLowerCase() === token ||
    template.inventoryNicheKey === token ||
    normalizeCommerceNicheToken(template.title) === token
  ) ?? null;
}

export function companySheetsNicheTemplateForSchema(schemaVersion: string | null | undefined) {
  return COMPANY_SHEETS_NICHE_TEMPLATES.find((template) => template.schemaVersion === schemaVersion) ?? null;
}
