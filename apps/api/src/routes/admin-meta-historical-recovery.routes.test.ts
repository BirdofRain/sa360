import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";

import { META_HISTORICAL_LEAD_IMPORT_CONFIRMATION } from "../services/source-intake/meta-historical-lead-recovery.contract.js";
import { emptyHistoricalRecoveryCounts } from "../services/source-intake/meta-historical-lead-recovery.contract.js";
import type { MetaHistoricalRecoveryReport } from "../services/source-intake/meta-historical-lead-recovery.service.js";
import { adminMetaHistoricalRecoveryRoutes } from "./admin-meta-historical-recovery.js";

const ADMIN_KEY = "historical-recovery-admin";
const EMAIL = "route.person@example.test";

function report(mode: "preview" | "import"): MetaHistoricalRecoveryReport {
  const counts = emptyHistoricalRecoveryCounts();
  counts.accessibleLeads = 3;
  counts.potentiallyRecoverable = 2;
  counts.imported = mode === "import" ? 2 : 0;
  return {
    ok: true,
    contract: "sa360.meta_historical_lead_recovery.v1",
    mode,
    runId: "run_test",
    graphApiVersion: "v25.0",
    scope: { pageIds: ["111111111111111"], formIds: null, createdAfter: null, createdBefore: null },
    pagesRequested: 1,
    pagesScanned: 1,
    pageInProgress: null,
    formsDiscovered: 4,
    formsScanned: 4,
    formsNotFound: [],
    observedCreatedTimeRange: { earliest: "2024-01-01T00:00:00.000Z", latest: "2024-02-01T00:00:00.000Z" },
    requestedDateRange: { createdAfter: null, createdBefore: null },
    counts,
    permissionFailures: [],
    inaccessibleForms: [],
    scan: { complete: true, reason: null, dateFilterMode: "graph" },
    importEligibility: {
      eligible: 2,
      blockedByExisting: 1,
      blockedByMissingTimestamp: 0,
      blockedByDateRange: 0,
      blockedByFormIdentity: 0,
      importExecuted: mode === "import",
    },
    writes: { sourceLeadEventsCreated: mode === "import" ? 2 : 0, clientsCreated: 0, sourceAssociationsCreated: 0, deliveryJobsEnqueued: 0 },
    checkpoint: {
      version: 1,
      scopeKey: "scope",
      graphApiVersion: "v25.0",
      runId: "run_test",
      pageIds: ["111111111111111"],
      requestedFormIds: null,
      pageIndex: 1,
      formCursor: null,
      formsEnumerated: false,
      pendingForms: [],
      currentForm: null,
      completedFormKeys: [],
      discoveredFormIds: [],
      counts,
      earliestCreatedTime: "2024-01-01T00:00:00.000Z",
      latestCreatedTime: "2024-02-01T00:00:00.000Z",
      inaccessibleForms: [],
      permissionFailures: [],
      dateFilterMode: "graph",
      complete: true,
      stopReason: null,
    },
    progress: { stage: "complete", pagesFinished: 1, formsDiscovered: 4, formsCompleted: 4, graphCallsThisRequest: 2 },
  };
}

async function withAdmin<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  try {
    return await fn();
  } finally {
    if (previous === undefined) delete process.env.ADMIN_API_KEY;
    else process.env.ADMIN_API_KEY = previous;
  }
}

test("historical recovery routes fail closed and do not echo consumer data", async () => {
  await withAdmin(async () => {
    let previews = 0;
    let imports = 0;
    const app = Fastify({ logger: false });
    await app.register(adminMetaHistoricalRecoveryRoutes, {
      prefix: "/admin/v1",
      recoveryEnabledImpl: () => false,
      importEnabledImpl: () => false,
      previewImpl: async () => {
        previews += 1;
        return report("preview");
      },
      importImpl: async () => {
        imports += 1;
        return report("import");
      },
    });

    const denied = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/preview",
      payload: { pageIds: ["111111111111111"] },
    });
    assert.equal(denied.statusCode, 401);

    const closed = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/preview",
      headers: { "x-sa360-admin-key": ADMIN_KEY, "content-type": "application/json" },
      payload: { pageIds: ["111111111111111"], email: EMAIL },
    });
    assert.equal(closed.statusCode, 409);
    assert.equal(closed.json().error, "recovery_disabled");
    assert.equal(previews, 0);
    assert.equal(closed.body.includes(EMAIL), false);

    const importClosed = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/import",
      headers: { "x-sa360-admin-key": ADMIN_KEY, "content-type": "application/json" },
      payload: { pageIds: ["111111111111111"], confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION },
    });
    assert.equal(importClosed.statusCode, 409);
    assert.equal(importClosed.json().error, "recovery_disabled");
    assert.equal(imports, 0);
    await app.close();
  });
});

test("preview and import routes honor the separate gates", async () => {
  await withAdmin(async () => {
    let imports = 0;
    let allowImport = false;
    const app = Fastify({ logger: false });
    await app.register(adminMetaHistoricalRecoveryRoutes, {
      prefix: "/admin/v1",
      recoveryEnabledImpl: () => true,
      importEnabledImpl: () => allowImport,
      previewImpl: async () => report("preview"),
      importImpl: async () => {
        imports += 1;
        return report("import");
      },
    });

    const preview = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/preview",
      headers: { "x-sa360-admin-key": ADMIN_KEY, "content-type": "application/json" },
      payload: { pageIds: ["111111111111111"] },
    });
    assert.equal(preview.statusCode, 200);
    const previewBody = preview.json() as MetaHistoricalRecoveryReport;
    assert.equal(previewBody.pagesScanned, 1);
    assert.equal(previewBody.formsScanned, 4);
    assert.equal(previewBody.counts.potentiallyRecoverable, 2);
    assert.equal(previewBody.importEligibility.importExecuted, false);
    assert.equal(previewBody.scan.complete, true);

    const blocked = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/import",
      headers: { "x-sa360-admin-key": ADMIN_KEY, "content-type": "application/json" },
      payload: { pageIds: ["111111111111111"], confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION },
    });
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error, "import_disabled");
    assert.equal(imports, 0);

    allowImport = true;
    const unconfirmed = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/import",
      headers: { "x-sa360-admin-key": ADMIN_KEY, "content-type": "application/json" },
      payload: { pageIds: ["111111111111111"], confirmation: "import" },
    });
    assert.equal(unconfirmed.statusCode, 409);
    assert.equal(unconfirmed.json().error, "confirmation_required");
    assert.equal(imports, 0);

    const imported = await app.inject({
      method: "POST",
      url: "/admin/v1/meta-lead-recovery/import",
      headers: { "x-sa360-admin-key": ADMIN_KEY, "content-type": "application/json" },
      payload: {
        pageIds: ["111111111111111"],
        confirmation: META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
      },
    });
    assert.equal(imported.statusCode, 200);
    assert.equal(imported.json().importEligibility.importExecuted, true);
    assert.equal(imported.json().writes.deliveryJobsEnqueued, 0);
    assert.equal(imports, 1);
    await app.close();
  });
});
