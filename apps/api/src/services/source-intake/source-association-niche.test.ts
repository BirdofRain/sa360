import assert from "node:assert/strict";
import test from "node:test";

import { applyConfirmedSourceLeadTypeNiche } from "./source-association-niche.js";

function payload(nicheKey?: string): Record<string, unknown> {
  return {
    routing: nicheKey ? { niche_key: nicheKey } : {},
    state: {},
  };
}

test("a confirmed mortgage source classifies a lead that has no niche", () => {
  const normalized = payload();
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "unresolved",
    allowStamp: true,
  });
  assert.equal(result.status, "resolved");
  assert.equal(result.campaignNicheKey, "MTG");
  assert.equal(result.inventoryNicheKey, "mortgage_protection");
  assert.equal((normalized.routing as { niche_key: string }).niche_key, "mortgage_protection");
  assert.notEqual(result.campaignNicheKey, "VET");
});

test("Veteran Mortgage is not rewritten to Veteran or Mortgage", () => {
  const normalized = payload();
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "vet_mortgage_web_form",
    allowStamp: true,
  });
  assert.equal(result.campaignNicheKey, "VET_MORTGAGE");
  assert.equal(result.inventoryNicheKey, "vet_mortgage");
  assert.notEqual(result.campaignNicheKey, "VET");
  assert.notEqual(result.campaignNicheKey, "MTG");
});

test("standard Final Expense is not rewritten to Veteran", () => {
  const normalized = payload();
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "final_expense_web_form",
    allowStamp: true,
  });
  assert.equal(result.campaignNicheKey, "FEX");
  assert.equal(result.inventoryNicheKey, "final_expense");
  assert.notEqual(result.inventoryNicheKey, "vet_fex");
});

test("an explicit trusted niche that disagrees is kept and marked for review", () => {
  const normalized = {
    routing: { niche_key: "VET", niche_label: "Veteran", product_type: "Final Expense" },
    state: { lead_type: "VET" },
    contact: { first_name: "Kept" },
  };
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "niche_key",
    allowStamp: true,
  });
  const routing = normalized.routing as {
    niche_key: string;
    niche_label: string;
    product_type: string;
    source_association_niche: { status: string; reasonCodes: string[]; leadTypeKey: string };
  };
  assert.equal(result.status, "conflict");
  assert.deepEqual(result.reasonCodes, ["niche_classification_conflict"]);
  assert.equal(routing.niche_key, "VET");
  assert.equal(routing.niche_label, "Veteran");
  assert.equal(routing.product_type, "Final Expense");
  assert.equal(normalized.state.lead_type, "VET");
  assert.equal(normalized.contact.first_name, "Kept");
  assert.equal(routing.source_association_niche.status, "conflict");
  assert.deepEqual(routing.source_association_niche.reasonCodes, ["niche_classification_conflict"]);
  assert.equal(routing.source_association_niche.leadTypeKey, "mortgage_web_form");
});

test("a funnel-name niche yields to the confirmed source Lead Type", () => {
  const normalized = payload("vet_fex");
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "nurse_web_form",
    payloadResolutionSource: "funnel_form_name",
    allowStamp: true,
  });
  assert.equal(result.status, "resolved");
  assert.equal((normalized.routing as { niche_key: string }).niche_key, "nurse_life");
  assert.equal((normalized.routing as { niche_label: string }).niche_label, "Nurse");
});

test("an inferred Veteran key and label yields to Mortgage Protection", () => {
  const normalized = {
    routing: { niche_key: "vet_fex", niche_label: "Veteran", product_type: "Final Expense" },
    state: { lead_type: "VET" },
    raw_note: "kept",
  };
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "funnel_form_name",
    allowStamp: true,
  });
  const routing = normalized.routing as { niche_key: string; niche_label: string; product_type: string };
  assert.equal(result.status, "resolved");
  assert.equal(routing.niche_key, "mortgage_protection");
  assert.equal(routing.niche_label, "Mortgage Protection");
  assert.equal(normalized.state.lead_type, "VET");
  assert.equal(normalized.raw_note, "kept");
});

test("an inferred Veteran key and label yields to Veteran Mortgage", () => {
  const normalized = {
    routing: { niche_key: "VET", niche_label: "Veteran" },
    state: {},
  };
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "vet_mortgage_web_form",
    payloadResolutionSource: "trusted_route_key",
    allowStamp: true,
  });
  const routing = normalized.routing as { niche_key: string; niche_label: string };
  assert.equal(result.status, "resolved");
  assert.equal(result.campaignNicheKey, "VET_MORTGAGE");
  assert.equal(routing.niche_key, "vet_mortgage");
  assert.equal(routing.niche_label, "Veteran Mortgage");
  assert.notEqual(routing.niche_key, "vet_fex");
  assert.notEqual(routing.niche_key, "mortgage_protection");
});

test("an inferred Mortgage key and label yields to Final Expense", () => {
  const normalized = {
    routing: { niche_key: "mortgage_protection", niche_label: "Mortgage Protection" },
    state: {},
  };
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "final_expense_web_form",
    payloadResolutionSource: "funnel_form_name",
    allowStamp: true,
  });
  const routing = normalized.routing as { niche_key: string; niche_label: string };
  assert.equal(result.status, "resolved");
  assert.equal(routing.niche_key, "final_expense");
  assert.equal(routing.niche_label, "Final Expense");
  assert.notEqual(routing.niche_key, "vet_fex");
});

test("an agreeing inventory niche is not replaced", () => {
  const normalized = {
    routing: { niche_key: "mortgage_protection", niche_label: "Mortgage Protection" },
    state: {},
  };
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "funnel_form_name",
    allowStamp: true,
  });
  const routing = normalized.routing as { niche_key: string; niche_label: string };
  assert.equal(result.status, "agreement");
  assert.equal(routing.niche_key, "mortgage_protection");
  assert.equal(routing.niche_label, "Mortgage Protection");
});

test("an agreeing classification keeps a previously stored label", () => {
  const normalized = {
    routing: { niche_key: "MTG", niche_label: "Mortgage" },
    state: {},
  };
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "niche_key",
    allowStamp: true,
  });
  const routing = normalized.routing as { niche_key: string; niche_label: string };
  assert.equal(result.status, "agreement");
  assert.equal(routing.niche_key, "MTG");
  assert.equal(routing.niche_label, "Mortgage");
});

test("a client default cannot stamp when the source association did not win", () => {
  const normalized = payload("NURSE");
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "vet_web_form",
    payloadResolutionSource: "unresolved",
    allowStamp: false,
  });
  assert.equal(result.status, "unclassified");
  assert.equal((normalized.routing as { niche_key: string }).niche_key, "NURSE");
  assert.equal((normalized.routing as { source_association_niche?: unknown }).source_association_niche, undefined);
});

test("a missing Lead Type leaves the lead unclassified and stored", () => {
  const normalized = payload();
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: null,
    allowStamp: true,
  });
  assert.equal(result.status, "unclassified");
  assert.equal((normalized.routing as { niche_key?: string }).niche_key, undefined);
});

test("an unknown Lead Type is not applied", () => {
  const normalized = payload();
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "widget_web_form",
    allowStamp: true,
  });
  assert.equal(result.status, "unclassified");
  assert.equal((normalized.routing as { niche_key?: string }).niche_key, undefined);
});
