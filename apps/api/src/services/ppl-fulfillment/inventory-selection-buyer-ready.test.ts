import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import type { PrismaClient } from "@prisma/client";

import { fingerprintIdentityValue } from "../../lib/identity-fingerprint.js";
import {
  commitPplInventorySelection,
  previewPplInventorySelection,
  queryEligibleInventoryCandidatesBounded,
} from "./inventory-selection.service.js";

type FakeItem = {
  id: string;
  generatedAt: Date;
  status: string;
  inventoryClass: string;
  nicheKey: string;
  normalizedState: string;
  originClientAccountId?: string | null;
  inventoryLot: { supplierAccountId: string | null; status: string };
  sourceLeadEvent: {
    id: string;
    receivedAt: Date;
    sourceProvider?: string | null;
    sourceCampaignId?: string | null;
    normalizedPayloadJson: unknown;
    rawPayloadJson: unknown;
    enrichmentMetadataJson: unknown;
  };
};

function daysAgo(days: number, evaluatedAt: Date): Date {
  return new Date(evaluatedAt.getTime() - days * 86400000);
}

function makeItem(input: {
  id: string;
  evaluatedAt: Date;
  phone: string;
  email: string;
  first?: string;
  last?: string;
  age?: unknown;
  omitAge?: boolean;
  rawAge?: unknown;
  state?: string;
  ageDays?: number;
  originClientAccountId?: string | null;
  sourceProvider?: string | null;
  sourceCampaignId?: string | null;
}): FakeItem {
  const contact = {
    first_name: input.first ?? "Ada",
    last_name: input.last ?? "Lee",
    phone_e164: input.phone,
    email: input.email,
    state: input.state ?? "NC",
  };
  const payload: Record<string, unknown> = { contact };
  if (!input.omitAge) {
    payload.lead_details = { consumer_age: input.age ?? 62 };
  }
  return {
    id: input.id,
    generatedAt: daysAgo(input.ageDays ?? 45, input.evaluatedAt),
    status: "available",
    inventoryClass: "aged",
    nicheKey: "vet",
    normalizedState: input.state ?? "NC",
    originClientAccountId: input.originClientAccountId ?? null,
    inventoryLot: { supplierAccountId: "supplier_ok", status: "active" },
    sourceLeadEvent: {
      id: `evt-${input.id}`,
      receivedAt: daysAgo(61, input.evaluatedAt),
      sourceProvider: input.sourceProvider,
      sourceCampaignId: input.sourceCampaignId,
      normalizedPayloadJson: payload,
      rawPayloadJson: input.rawAge == null ? {} : { consumer_age: input.rawAge },
      enrichmentMetadataJson: {},
    },
  };
}

function buildInventoryFakeDb(
  allItems: FakeItem[],
  opts: {
    priorFingerprints?: Array<{ phone?: string; email?: string }>;
    clientAccountId?: string;
    requestedQuantity?: number;
    funnels?: Array<{
      id: string;
      provider: string;
      providerFunnelId: string | null;
      parentUrlKey: string | null;
      pageSlug: string | null;
      associationStatus: string;
      originClientAccountId: string | null;
    }>;
  } = {}
) {
  let findManyCalls = 0;
  let transactionCalls = 0;
  const clientAccountId = opts.clientAccountId ?? "client_a";
  const requestedQuantity = opts.requestedQuantity ?? 50;

  const db = {
    buyerDeliveredIdentity: {
      findMany: async (args?: { where?: { clientAccountId?: string } }) => {
        if (args?.where?.clientAccountId && args.where.clientAccountId !== clientAccountId) {
          return [];
        }
        return (opts.priorFingerprints ?? []).map((row) => ({
          phoneFingerprint: row.phone ?? null,
          emailFingerprint: row.email ?? null,
        }));
      },
    },
    protectedAgentExclusion: {
      findMany: async () => [],
    },
    leadOrderLine: {
      findMany: async () => [],
    },
    leadOrder: {
      findUnique: async ({ where }: { where: { id: string } }) => ({
        id: where.id,
        status: "active",
        canceledAt: null,
        completedAt: null,
        pausedAt: null,
        orderKind: "pay_per_lead",
        nicheKey: "vet",
        statesJson: ["NC"],
        clientAccountId,
        requestedQuantity,
        leadVolume: requestedQuantity,
      }),
    },
    leadAllocation: {
      findMany: async () => [],
      findFirst: async () => null,
    },
    sourceFunnel: {
      findUnique: async ({
        where,
      }: {
        where: Record<string, { provider?: string; providerFunnelId?: string; parentUrlKey?: string }>;
      }) => {
        const funnels = opts.funnels ?? [];
        if (where.provider_providerFunnelId) {
          const key = where.provider_providerFunnelId;
          return (
            funnels.find(
              (row) => row.provider === key.provider && row.providerFunnelId === key.providerFunnelId
            ) ?? null
          );
        }
        if (where.provider_parentUrlKey) {
          const key = where.provider_parentUrlKey;
          return (
            funnels.find(
              (row) => row.provider === key.provider && row.parentUrlKey === key.parentUrlKey
            ) ?? null
          );
        }
        return null;
      },
      findMany: async ({
        where,
      }: {
        where: { provider: string; pageSlug: string; associationStatus: string };
      }) =>
        (opts.funnels ?? []).filter(
          (row) =>
            row.provider === where.provider &&
            row.pageSlug === where.pageSlug &&
            row.associationStatus === where.associationStatus &&
            row.originClientAccountId != null
        ),
    },
    leadInventoryItem: {
      findMany: async (args: { where: Record<string, unknown>; take: number }) => {
        findManyCalls += 1;
        let rows = [...allItems].sort((a, b) => {
          const d = a.generatedAt.getTime() - b.generatedAt.getTime();
          if (d !== 0) return d;
          return a.id.localeCompare(b.id);
        });
        const and = args.where.AND as Array<Record<string, unknown>> | undefined;
        if (and) {
          for (const clause of and) {
            if (clause.OR && Array.isArray(clause.OR)) {
              const or = clause.OR as Array<Record<string, unknown>>;
              if (or.some((entry) => entry.id != null || entry.generatedAt != null)) {
                const gtGen = or.find((entry) => {
                  const g = entry.generatedAt as { gt?: Date } | undefined;
                  return g && typeof g === "object" && "gt" in g;
                });
                const eqGen = or.find((entry) => entry.id != null);
                if (gtGen || eqGen) {
                  const cursorGen = (gtGen?.generatedAt as { gt?: Date } | undefined)?.gt;
                  const cursorId = (eqGen?.id as { gt?: string } | undefined)?.gt;
                  rows = rows.filter((row) => {
                    if (!cursorGen) return true;
                    if (row.generatedAt.getTime() > cursorGen.getTime()) return true;
                    if (
                      cursorId &&
                      row.generatedAt.getTime() === cursorGen.getTime() &&
                      row.id > cursorId
                    ) {
                      return true;
                    }
                    return false;
                  });
                }
              }
            }
          }
        }
        return rows.slice(0, args.take);
      },
    },
    $transaction: async () => {
      transactionCalls += 1;
      throw new Error("transaction_should_not_run_on_fail_closed_or_quantity_probe");
    },
  };

  return {
    db: db as unknown as PrismaClient,
    getFindManyCalls: () => findManyCalls,
    getTransactionCalls: () => transactionCalls,
  };
}

/** Preview/commit evaluate age against `new Date()`, so fixtures are relative to now. */
function nowEvaluatedAt(): Date {
  return new Date();
}

function valid(id: string, n: number): FakeItem {
  return makeItem({
    id,
    evaluatedAt: nowEvaluatedAt(),
    phone: `+1555400${String(n).padStart(4, "0")}`,
    email: `${id}@example.test`,
  });
}

let previousSelectionFlag: string | undefined;

before(() => {
  previousSelectionFlag = process.env.SA360_PPL_SELECTION_ENABLED;
  process.env.SA360_PPL_SELECTION_ENABLED = "true";
});

after(() => {
  if (previousSelectionFlag === undefined) delete process.env.SA360_PPL_SELECTION_ENABLED;
  else process.env.SA360_PPL_SELECTION_ENABLED = previousSelectionFlag;
});

test("A: missing consumer age is excluded and still respects the commerce bucket", async () => {
  const missingAge = makeItem({
    id: "missing-age",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551001",
    email: "missing-age@example.test",
    omitAge: true,
    ageDays: 60,
  });
  const tooFresh = makeItem({
    id: "too-fresh",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551002",
    email: "too-fresh@example.test",
    omitAge: true,
    ageDays: 5,
  });
  const ok = valid("ok-after-missing-age", 2);
  const { db } = buildInventoryFakeDb([tooFresh, missingAge, ok], {
    requestedQuantity: 1,
  });

  const preview = await previewPplInventorySelection(
    { orderId: "order-a", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.equal(preview.selectedQuantity, 1);
  assert.deepEqual(preview.selectedItemIds, ["ok-after-missing-age"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 1);
  assert.equal(preview.exclusionCounts?.consumerAgeMissing, 1);
  assert.equal(preview.exclusionCounts?.ageBucketMismatch, 1);
});

test("A2: an age recoverable only from the raw payload is still selectable", async () => {
  const rawOnly = makeItem({
    id: "raw-age-only",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551101",
    email: "raw-age-only@example.test",
    omitAge: true,
    rawAge: "84",
    ageDays: 60,
  });
  const { db } = buildInventoryFakeDb([rawOnly], { requestedQuantity: 1 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-a2", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["raw-age-only"]);
  assert.equal(preview.exclusionCounts?.consumerAgeMissing, 0);
});

test("A3: an age over the maximum sellable age is excluded as its own reason", async () => {
  const overMax = makeItem({
    id: "over-max-age",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551201",
    email: "over-max@example.test",
    age: 87,
    ageDays: 60,
  });
  const atMax = makeItem({
    id: "at-max-age",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551202",
    email: "at-max@example.test",
    age: 86,
    ageDays: 59,
  });
  const invalid = makeItem({
    id: "invalid-age",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551203",
    email: "invalid-age@example.test",
    age: "not-an-age",
    ageDays: 58,
  });
  const { db } = buildInventoryFakeDb([overMax, atMax, invalid], { requestedQuantity: 3 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-a3", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 3 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["at-max-age"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 2);
  assert.equal(preview.exclusionCounts?.consumerAgeOverMaximum, 1);
  assert.equal(preview.exclusionCounts?.consumerAgeInvalid, 1);
  assert.equal(preview.exclusionCounts?.consumerAgeMissing, 0);
});

test("B: one-character first name does not consume reserved quantity", async () => {
  const bad = makeItem({
    id: "short-first",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551003",
    email: "short-first@example.test",
    first: "A",
    ageDays: 60,
  });
  const ok = valid("ok-after-short-first", 4);
  const { db } = buildInventoryFakeDb([bad, ok], { requestedQuantity: 1 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-b", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["ok-after-short-first"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 1);
});

test("C: one-character last name does not consume reserved quantity", async () => {
  const bad = makeItem({
    id: "short-last",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551005",
    email: "short-last@example.test",
    last: "L",
    ageDays: 60,
  });
  const ok = valid("ok-after-short-last", 6);
  const { db } = buildInventoryFakeDb([bad, ok], { requestedQuantity: 1 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-c", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["ok-after-short-last"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 1);
});

test("D: whitespace/multi-part first name does not consume reserved quantity", async () => {
  const bad = makeItem({
    id: "multi-first",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551007",
    email: "multi-first@example.test",
    first: "Mary Ann",
    ageDays: 60,
  });
  const ok = valid("ok-after-multi-first", 8);
  const { db } = buildInventoryFakeDb([bad, ok], { requestedQuantity: 1 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-d", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["ok-after-multi-first"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 1);
});

test("E: a malformed spaced last name does not consume reserved quantity", async () => {
  const bad = makeItem({
    id: "multi-last",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025551009",
    email: "multi-last@example.test",
    last: "Van\tDyke",
    ageDays: 60,
  });
  const ok = valid("ok-after-multi-last", 10);
  const { db } = buildInventoryFakeDb([bad, ok], { requestedQuantity: 1 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-e", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["ok-after-multi-last"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 1);
});

test("a spaced compound surname fills a selection slot and the stored name stays intact", async () => {
  const evaluatedAt = nowEvaluatedAt();
  const compound = makeItem({
    id: "compound-last",
    evaluatedAt,
    phone: "+12025551011",
    email: "compound-last@example.test",
    last: "De La Cruz",
    ageDays: 61,
  });
  const malformed = makeItem({
    id: "malformed-last",
    evaluatedAt,
    phone: "+12025551013",
    email: "malformed-last@example.test",
    last: "A Lee",
    ageDays: 60,
  });
  const { db } = buildInventoryFakeDb([malformed, compound], { requestedQuantity: 1 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-compound", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 1 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["compound-last"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 1);
  const stored = compound.sourceLeadEvent.normalizedPayloadJson as {
    contact: { last_name: string };
  };
  assert.equal(stored.contact.last_name, "De La Cruz");
});

test("F: selector searches beyond rejected candidates to satisfy requested quantity", async () => {
  const items: FakeItem[] = [
    makeItem({
      id: "bad-age",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552001",
      email: "bad-age@example.test",
      omitAge: true,
      ageDays: 57,
    }),
    makeItem({
      id: "bad-first",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552002",
      email: "bad-first@example.test",
      first: "J",
      ageDays: 56,
    }),
    makeItem({
      id: "good-1",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552003",
      email: "good-1@example.test",
      ageDays: 55,
    }),
    makeItem({
      id: "bad-last",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552004",
      email: "bad-last@example.test",
      last: "Q",
      ageDays: 54,
    }),
    makeItem({
      id: "bad-multi-first",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552005",
      email: "bad-mf@example.test",
      first: "Ann Marie",
      ageDays: 53,
    }),
    makeItem({
      id: "good-2",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552006",
      email: "good-2@example.test",
      ageDays: 52,
    }),
    makeItem({
      id: "bad-multi-last",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552007",
      email: "bad-ml@example.test",
      last: "De  La Cruz",
      ageDays: 51,
    }),
    makeItem({
      id: "good-3",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025552008",
      email: "good-3@example.test",
      ageDays: 50,
    }),
  ];
  const { db } = buildInventoryFakeDb(items, { requestedQuantity: 3 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-f", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 3 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.equal(preview.selectedQuantity, 3);
  assert.deepEqual(preview.selectedItemIds, ["good-1", "good-2", "good-3"]);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 5);
  assert.equal(preview.exclusionCounts?.consumerAgeMissing, 1);
  assert.equal(preview.shortfallQuantity, 0);
});

test("G: 50 requested with sufficient valid inventory reserves 50, not 52/53", async () => {
  const items: FakeItem[] = [];
  for (let i = 0; i < 8; i += 1) {
    items.push(
      makeItem({
        id: `reject-${i}`,
        evaluatedAt: nowEvaluatedAt(),
        phone: `+15554003${String(i).padStart(3, "0")}`,
        email: `reject-${i}@example.test`,
        first: i % 2 === 0 ? "A" : "Mary Sue",
      })
    );
  }
  for (let i = 0; i < 70; i += 1) {
    items.push(valid(`good-${String(i).padStart(3, "0")}`, 100 + i));
  }
  const { db } = buildInventoryFakeDb(items, { requestedQuantity: 50 });
  const preview = await previewPplInventorySelection(
    { orderId: "order-g", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 50 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.equal(preview.requestedQuantity, 50);
  assert.equal(preview.selectedQuantity, 50);
  assert.ok(preview.eligibleQuantity >= 50);
  assert.ok(preview.eligibleQuantity <= 50 + 25);
  assert.notEqual(preview.selectedQuantity, 52);
  assert.notEqual(preview.selectedQuantity, 53);
  assert.equal(preview.shortfallQuantity, 0);
  assert.equal(preview.selectedItemIds.length, 50);
  assert.ok(preview.selectedItemIds.every((id) => id.startsWith("good-")));
});

test("H: insufficient valid inventory stays fail-safe (partial shortfall or no_inventory)", async () => {
  const threeValid = [valid("only-1", 1), valid("only-2", 2), valid("only-3", 3)];
  const invalids = [
    makeItem({
      id: "h-missing-age",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025554001",
      email: "h-missing@example.test",
      omitAge: true,
    }),
    makeItem({
      id: "h-short-first",
      evaluatedAt: nowEvaluatedAt(),
      phone: "+12025554002",
      email: "h-short@example.test",
      first: "B",
    }),
  ];
  const partialDb = buildInventoryFakeDb([...invalids, ...threeValid], {
    requestedQuantity: 50,
  });
  const partial = await previewPplInventorySelection(
    { orderId: "order-h-partial", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 50 },
    partialDb.db
  );
  assert.equal(partial.ok, true);
  if (!partial.ok) return;
  assert.equal(partial.selectedQuantity, 3);
  assert.equal(partial.shortfallQuantity, 47);
  assert.equal(partial.selectedItemIds?.includes("h-missing-age"), false);
  assert.equal(partial.requestedQuantity, 50);
  assert.equal(partial.diagnostics?.selectionComplete, true);

  const emptyDb = buildInventoryFakeDb(invalids, { requestedQuantity: 50 });
  const empty = await previewPplInventorySelection(
    { orderId: "order-h-empty", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 50 },
    emptyDb.db
  );
  assert.equal(empty.ok, false);
  if (empty.ok) return;
  assert.equal(empty.code, "no_inventory");
  assert.equal(empty.selectedQuantity, 0);
  assert.equal(empty.shortfallQuantity, 50);
  assert.deepEqual(empty.reasons, ["eligible_inventory_shortage"]);

  const emptyCommit = await commitPplInventorySelection(
    {
      orderId: "order-h-empty",
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      requestedQuantity: 50,
      idempotencyKey: "buyer-ready-h",
    },
    emptyDb.db
  );
  assert.equal(emptyCommit.ok, false);
  if (emptyCommit.ok) return;
  assert.equal(emptyCommit.code, "no_inventory");
  assert.equal(emptyDb.getTransactionCalls(), 0);
});

test("I2: 10-digit historical fingerprint excludes +1 E.164 of the same number", async () => {
  const priorPhoneE164 = "+12025555001";
  const historicalTenDigit = "2025555001";
  const prior = makeItem({
    id: "prior-ten-digit-history",
    evaluatedAt: nowEvaluatedAt(),
    phone: priorPhoneE164,
    email: "prior-ten@example.test",
  });
  const other = valid("other-ten-ok", 52);
  const { db } = buildInventoryFakeDb([prior, other], {
    requestedQuantity: 2,
    priorFingerprints: [
      {
        phone: fingerprintIdentityValue("phone", historicalTenDigit),
        email: fingerprintIdentityValue("email", "prior-ten@example.test"),
      },
    ],
  });
  const preview = await previewPplInventorySelection(
    { orderId: "order-i2", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 2 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["other-ten-ok"]);
  assert.equal(preview.exclusionCounts?.sameBuyerPriorDelivery, 1);
});

test("I: same-buyer protection still holds for otherwise buyer-ready leads", async () => {
  const priorPhone = "+12025555001";
  const priorEmail = "prior-buyer@example.test";
  const prior = makeItem({
    id: "prior-same-buyer",
    evaluatedAt: nowEvaluatedAt(),
    phone: priorPhone,
    email: priorEmail,
  });
  const other = valid("other-ok", 52);
  const { db } = buildInventoryFakeDb([prior, other], {
    requestedQuantity: 2,
    priorFingerprints: [
      {
        phone: fingerprintIdentityValue("phone", priorPhone),
        email: fingerprintIdentityValue("email", priorEmail),
      },
    ],
  });
  const preview = await previewPplInventorySelection(
    { orderId: "order-i", commerceAgeBucketKeys: ["COMMERCE_1_3_MO"], requestedQuantity: 2 },
    db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, ["other-ok"]);
  assert.equal(preview.exclusionCounts?.sameBuyerPriorDelivery, 1);
  assert.equal(preview.exclusionCounts?.notBuyerReady, 0);
  assert.equal(preview.shortfallQuantity, 1);
});

test("J: tenant isolation remains intact — prior delivery is buyer-scoped", async () => {
  const sharedPhone = "+12025556001";
  const sharedEmail = "shared-identity@example.test";
  const shared = makeItem({
    id: "shared-identity",
    evaluatedAt: nowEvaluatedAt(),
    phone: sharedPhone,
    email: sharedEmail,
  });
  const fingerprints = [
    {
      phone: fingerprintIdentityValue("phone", sharedPhone),
      email: fingerprintIdentityValue("email", sharedEmail),
    },
  ];

  const buyerA = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_a",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([shared], {
      clientAccountId: "client_a",
      priorFingerprints: fingerprints,
    }).db
  );
  assert.deepEqual(
    buyerA.candidates.map((row) => row.item.id),
    []
  );
  assert.equal(buyerA.exclusionCounts.sameBuyerPriorDelivery, 1);

  const buyerB = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_b",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([shared], {
      clientAccountId: "client_b",
      priorFingerprints: [],
    }).db
  );
  assert.deepEqual(
    buyerB.candidates.map((row) => row.item.id),
    ["shared-identity"]
  );
  assert.equal(buyerB.exclusionCounts.sameBuyerPriorDelivery, 0);
});

test("K: confirmed origin client cannot receive its own aged lead; unrelated buyer and null origin stay eligible", async () => {
  const originOwned = makeItem({
    id: "origin-owned",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025557001",
    email: "origin.owned@example.test",
    originClientAccountId: "client_origin",
  });
  const nullOrigin = makeItem({
    id: "null-origin",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025557002",
    email: "null.origin@example.test",
    originClientAccountId: null,
  });

  const originBuyer = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_origin",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([originOwned, nullOrigin], { clientAccountId: "client_origin" }).db
  );
  assert.deepEqual(
    originBuyer.candidates.map((row) => row.item.id),
    ["null-origin"]
  );
  assert.equal(originBuyer.exclusionCounts.originClient, 1);
  assert.equal(originBuyer.exclusionCounts.sameBuyerPriorDelivery, 0);

  const otherBuyer = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_other",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([originOwned, nullOrigin], { clientAccountId: "client_other" }).db
  );
  assert.deepEqual(
    otherBuyer.candidates.map((row) => row.item.id).sort(),
    ["null-origin", "origin-owned"]
  );
  assert.equal(otherBuyer.exclusionCounts.originClient, 0);
  assert.equal(otherBuyer.exclusionCounts.sameBuyerPriorDelivery, 0);
});

test("K4: missing and unconfirmed origin stay eligible; confirmed buyer origin and prior delivery do not", async () => {
  const evaluatedAt = nowEvaluatedAt();
  const unknown = makeItem({
    id: "unknown-manual",
    evaluatedAt,
    phone: "+12025557101",
    email: "unknown.manual@example.test",
    originClientAccountId: null,
    sourceProvider: "manual_import",
    ageDays: 50,
  });
  const unconfirmed = makeItem({
    id: "unconfirmed-funnel",
    evaluatedAt,
    phone: "+12025557102",
    email: "unconfirmed.funnel@example.test",
    originClientAccountId: null,
    sourceProvider: "leadcapture_io",
    sourceCampaignId: "funnel-suggested",
    ageDays: 55,
  });
  const confirmedBuyer = makeItem({
    id: "confirmed-buyer",
    evaluatedAt,
    phone: "+12025557103",
    email: "confirmed.buyer@example.test",
    originClientAccountId: null,
    sourceProvider: "leadcapture_io",
    sourceCampaignId: "my.leadcapture.io/p/buyer-page",
    ageDays: 58,
  });
  const confirmedOther = makeItem({
    id: "confirmed-other",
    evaluatedAt,
    phone: "+12025557104",
    email: "confirmed.other@example.test",
    originClientAccountId: null,
    sourceProvider: "leadcapture_io",
    sourceCampaignId: "funnel-other",
    ageDays: 48,
  });
  const seenUnknown = makeItem({
    id: "seen-unknown",
    evaluatedAt,
    phone: "+12025557105",
    email: "seen.unknown@example.test",
    originClientAccountId: null,
    sourceProvider: "manual_import",
    ageDays: 52,
  });
  const funnels = [
    {
      id: "funnel-suggested",
      provider: "leadcapture_io",
      providerFunnelId: "funnel-suggested",
      parentUrlKey: null,
      pageSlug: null,
      associationStatus: "suggested",
      originClientAccountId: "client_suggested",
    },
    {
      id: "funnel-buyer",
      provider: "leadcapture_io",
      providerFunnelId: null,
      parentUrlKey: "my.leadcapture.io/p/buyer-page",
      pageSlug: "buyer-page",
      associationStatus: "confirmed",
      originClientAccountId: "client_origin",
    },
    {
      id: "funnel-other",
      provider: "leadcapture_io",
      providerFunnelId: "funnel-other",
      parentUrlKey: null,
      pageSlug: null,
      associationStatus: "confirmed",
      originClientAccountId: "client_other_origin",
    },
  ];
  const items = [unknown, unconfirmed, confirmedBuyer, confirmedOther, seenUnknown];
  const seenFingerprint = fingerprintIdentityValue("phone", "+12025557105");
  const buyerDb = buildInventoryFakeDb(items, {
    clientAccountId: "client_origin",
    requestedQuantity: 10,
    funnels,
    priorFingerprints: [{ phone: seenFingerprint }],
  });
  const buyer = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_origin",
      exclusions: [],
      evaluatedAt,
      targetEligible: 10,
    },
    buyerDb.db
  );
  assert.deepEqual(buyer.candidates.map((row) => row.item.id), [
    "unconfirmed-funnel",
    "unknown-manual",
    "confirmed-other",
  ]);
  assert.equal(buyer.exclusionCounts.originClient, 1);
  assert.equal(buyer.exclusionCounts.sameBuyerPriorDelivery, 1);

  const preview = await previewPplInventorySelection(
    {
      orderId: "ord_origin",
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      requestedQuantity: 10,
    },
    buyerDb.db
  );
  assert.equal(preview.ok, true);
  if (!preview.ok) return;
  assert.deepEqual(preview.selectedItemIds, buyer.candidates.map((row) => row.item.id));
  assert.equal(buyerDb.getTransactionCalls(), 0);

  const otherDb = buildInventoryFakeDb(items, {
    clientAccountId: "client_second",
    requestedQuantity: 10,
    funnels,
  });
  const other = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_second",
      exclusions: [],
      evaluatedAt,
      targetEligible: 10,
    },
    otherDb.db
  );
  assert.deepEqual(
    other.candidates.map((row) => row.item.id).sort(),
    [
      "confirmed-buyer",
      "confirmed-other",
      "seen-unknown",
      "unconfirmed-funnel",
      "unknown-manual",
    ]
  );
  assert.equal(other.exclusionCounts.originClient, 0);
  assert.equal(other.exclusionCounts.sameBuyerPriorDelivery, 0);
});

test("K2: after origin stamp correction A→B, buyer B is excluded, A and unrelated stay eligible", async () => {
  const corrected = makeItem({
    id: "corrected-to-b",
    evaluatedAt: nowEvaluatedAt(),
    phone: "+12025557011",
    email: "corrected.to.b@example.test",
    originClientAccountId: "client_b",
  });

  const buyerB = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_b",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([corrected], { clientAccountId: "client_b" }).db
  );
  assert.deepEqual(buyerB.candidates.map((row) => row.item.id), []);
  assert.equal(buyerB.exclusionCounts.originClient, 1);

  const buyerA = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_a",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([corrected], { clientAccountId: "client_a" }).db
  );
  assert.deepEqual(buyerA.candidates.map((row) => row.item.id), ["corrected-to-b"]);
  assert.equal(buyerA.exclusionCounts.originClient, 0);

  const unrelated = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_other",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([corrected], { clientAccountId: "client_other" }).db
  );
  assert.deepEqual(unrelated.candidates.map((row) => row.item.id), ["corrected-to-b"]);
  assert.equal(unrelated.exclusionCounts.originClient, 0);
});

test("K3: BuyerDeliveredIdentity exclusion stays independent of a corrected origin stamp", async () => {
  const priorPhone = "+12025557021";
  const priorEmail = "corrected.prior@example.test";
  const corrected = makeItem({
    id: "corrected-prior",
    evaluatedAt: nowEvaluatedAt(),
    phone: priorPhone,
    email: priorEmail,
    originClientAccountId: "client_b",
  });
  const fingerprints = [
    {
      phone: fingerprintIdentityValue("phone", priorPhone),
      email: fingerprintIdentityValue("email", priorEmail),
    },
  ];

  const priorBuyer = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_a",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([corrected], {
      clientAccountId: "client_a",
      priorFingerprints: fingerprints,
    }).db
  );
  assert.deepEqual(priorBuyer.candidates.map((row) => row.item.id), []);
  assert.equal(priorBuyer.exclusionCounts.sameBuyerPriorDelivery, 1);
  assert.equal(priorBuyer.exclusionCounts.originClient, 0);

  const originBuyer = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_b",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([corrected], {
      clientAccountId: "client_b",
      priorFingerprints: [],
    }).db
  );
  assert.deepEqual(originBuyer.candidates.map((row) => row.item.id), []);
  assert.equal(originBuyer.exclusionCounts.originClient, 1);
  assert.equal(originBuyer.exclusionCounts.sameBuyerPriorDelivery, 0);

  const otherBuyer = await queryEligibleInventoryCandidatesBounded(
    {
      nicheKey: "vet",
      states: ["NC"],
      commerceAgeBucketKeys: ["COMMERCE_1_3_MO"],
      clientAccountId: "client_other",
      exclusions: [],
      evaluatedAt: nowEvaluatedAt(),
      targetEligible: 5,
    },
    buildInventoryFakeDb([corrected], {
      clientAccountId: "client_other",
      priorFingerprints: [],
    }).db
  );
  assert.deepEqual(otherBuyer.candidates.map((row) => row.item.id), ["corrected-prior"]);
  assert.equal(otherBuyer.exclusionCounts.originClient, 0);
  assert.equal(otherBuyer.exclusionCounts.sameBuyerPriorDelivery, 0);
});
