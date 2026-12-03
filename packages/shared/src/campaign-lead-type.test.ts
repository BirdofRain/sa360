import assert from "node:assert/strict";
import test from "node:test";

import {
  CAMPAIGN_LEAD_TYPE_KEYS,
  CAMPAIGN_LEAD_TYPE_LABELS,
  campaignLeadTypeKeyFromLabel,
  campaignLeadTypeLabel,
  campaignLeadTypeNiche,
  isCampaignLeadTypeKey,
} from "./campaign-lead-type.ts";

test("controlled campaign lead types use the exact delivery labels", () => {
  assert.equal(campaignLeadTypeLabel("vet_web_form"), "Vet Web Form");
  assert.equal(campaignLeadTypeLabel("nurse_web_form"), "Nurse Web Form");
  assert.equal(campaignLeadTypeLabel("trucker_web_form"), "Trucker Web Form");
  assert.equal(campaignLeadTypeLabel("vet_mortgage_web_form"), "Vet Mortgage Web Form");
  assert.equal(campaignLeadTypeLabel("mortgage_web_form"), "Mortgage Web Form");
  assert.equal(campaignLeadTypeLabel("final_expense_web_form"), "Final Expense Web Form");
  assert.equal(campaignLeadTypeLabel("health_web_form"), "Health Web Form");
  assert.equal(campaignLeadTypeLabel("iul_web_form"), "IUL Web Form");
  assert.equal(CAMPAIGN_LEAD_TYPE_LABELS.vet_web_form, "Vet Web Form");
});

test("only an exact key or exact label is a campaign lead type", () => {
  assert.equal(isCampaignLeadTypeKey("vet_web_form"), true);
  assert.equal(isCampaignLeadTypeKey("mortgage_web_form"), true);
  assert.equal(isCampaignLeadTypeKey("VET"), false);
  assert.equal(isCampaignLeadTypeKey("VET_MORTGAGE"), false);
  assert.equal(isCampaignLeadTypeKey("Vet Web Form"), false);
  assert.equal(isCampaignLeadTypeKey("vet mortgage"), false);
  assert.equal(campaignLeadTypeKeyFromLabel("Vet Web Form"), "vet_web_form");
  assert.equal(campaignLeadTypeKeyFromLabel("Vet Mortgage Web Form"), "vet_mortgage_web_form");
  assert.equal(campaignLeadTypeKeyFromLabel("Mortgage Web Form"), "mortgage_web_form");
  assert.equal(campaignLeadTypeKeyFromLabel("Final Expense Web Form"), "final_expense_web_form");
  assert.equal(campaignLeadTypeKeyFromLabel("vet web form"), null);
  assert.equal(campaignLeadTypeKeyFromLabel("Veteran"), null);
  assert.equal(campaignLeadTypeKeyFromLabel("Mortgage"), null);
});

test("Veteran Mortgage and Final Expense stay distinct from Veteran and Mortgage", () => {
  const veteran = campaignLeadTypeNiche("vet_web_form");
  const veteranMortgage = campaignLeadTypeNiche("vet_mortgage_web_form");
  const mortgage = campaignLeadTypeNiche("mortgage_web_form");
  const finalExpense = campaignLeadTypeNiche("final_expense_web_form");
  assert.equal(veteran.campaignNicheKey, "VET");
  assert.equal(veteranMortgage.campaignNicheKey, "VET_MORTGAGE");
  assert.equal(mortgage.campaignNicheKey, "MTG");
  assert.equal(finalExpense.campaignNicheKey, "FEX");
  assert.notEqual(veteranMortgage.campaignNicheKey, veteran.campaignNicheKey);
  assert.notEqual(veteranMortgage.campaignNicheKey, mortgage.campaignNicheKey);
  assert.notEqual(veteranMortgage.inventoryNicheKey, veteran.inventoryNicheKey);
  assert.notEqual(veteranMortgage.inventoryNicheKey, mortgage.inventoryNicheKey);
  assert.notEqual(finalExpense.campaignNicheKey, veteran.campaignNicheKey);
  assert.notEqual(finalExpense.inventoryNicheKey, veteran.inventoryNicheKey);
  assert.deepEqual(
    CAMPAIGN_LEAD_TYPE_KEYS.map((key) => CAMPAIGN_LEAD_TYPE_LABELS[key]),
    [
      "Vet Web Form",
      "Vet Mortgage Web Form",
      "Mortgage Web Form",
      "Final Expense Web Form",
      "Nurse Web Form",
      "Trucker Web Form",
      "Health Web Form",
      "IUL Web Form",
    ]
  );
});
