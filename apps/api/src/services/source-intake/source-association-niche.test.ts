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
  const normalized = payload("VET");
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "niche_key",
    allowStamp: true,
  });
  assert.equal(result.status, "conflict");
  assert.deepEqual(result.reasonCodes, ["niche_classification_conflict"]);
  assert.equal((normalized.routing as { niche_key: string }).niche_key, "VET");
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
});

test("an agreeing inventory niche is not replaced", () => {
  const normalized = payload("mortgage_protection");
  const result = applyConfirmedSourceLeadTypeNiche({
    normalized,
    leadTypeKey: "mortgage_web_form",
    payloadResolutionSource: "funnel_form_name",
    allowStamp: true,
  });
  assert.equal(result.status, "agreement");
  assert.equal((normalized.routing as { niche_key: string }).niche_key, "mortgage_protection");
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
