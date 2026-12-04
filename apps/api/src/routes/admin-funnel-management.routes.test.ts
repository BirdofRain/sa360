import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import Fastify from "fastify";

import type { FunnelRegistryIdentity } from "@sa360/shared";

import { adminFunnelManagementRoutes } from "./admin-funnel-management.js";

const ADMIN_KEY = "funnel-management-test-key";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const ROW: FunnelRegistryIdentity = {
  sourceFunnelId: "sf_sample",
  provider: "leadcapture_io",
  providerFunnelId: "00000000-0000-4000-8000-000000000099",
  parentUrlKey: "go.example.com/learn-sample",
  pageSlug: "learn-sample",
  observedFunnelName: "Sample funnel",
  associationStatus: "confirmed",
  originClientAccountId: "client_sample",
};

const PLAN_BODY = {
  sourceFunnelId: "sf_sample",
  hosting: "leadcapture_hosted",
  templateRef: "leadcapture:quiz",
  contentRef: null,
  scheduling: {
    schedulingUrl: "https://calendar.example/book",
    ctaEnabled: false,
    ctaLabel: null,
  },
  presentation: { headline: "Plain headline" },
  publicRoute: "go.example.com/learn-sample",
  providerFunnelId: ROW.providerFunnelId,
  requestedPublicRoute: "https://go.example.com/learn-sample-copy",
  existingPublicRoutes: ["go.example.com/learn-sample"],
};

test("funnel management stays off the observer allowlist and does not write", () => {
  const route = readFileSync(new URL("./admin-funnel-management.ts", import.meta.url), "utf8");
  const observer = readFileSync(
    path.join(repoRoot, "apps/admin-coc/src/lib/admin-coc-observer-access.ts"),
    "utf8"
  );
  assert.equal(observer.includes("funnel-management"), false);
  assert.equal(route.includes(".create("), false);
  assert.equal(route.includes(".update("), false);
  assert.equal(route.includes(".delete("), false);
  assert.equal(route.includes("leadcapture.io"), false);
  assert.match(route, /SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED/);
});

test("catalog and duplication plan stay disabled and reject foreign credentials", async () => {
  let reads = 0;
  const app = Fastify({ logger: false });
  await app.register(
    adminFunnelManagementRoutes,
    {
      env: { SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED: "false" },
      listFunnels: async () => {
        reads += 1;
        return { ok: true, items: [ROW], nextCursor: null };
      },
    }
  );
  process.env.ADMIN_API_KEY = ADMIN_KEY;

  const disabled = await app.inject({
    method: "GET",
    url: "/funnel-management/catalog",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(disabled.statusCode, 404);
  assert.equal(reads, 0);

  const portal = await app.inject({
    method: "POST",
    url: "/funnel-management/duplication-plan",
    headers: {
      "x-sa360-admin-key": ADMIN_KEY,
      "x-sa360-client-portal-key": "portal-secret",
    },
    payload: PLAN_BODY,
  });
  assert.equal(portal.statusCode, 403);
  assert.equal(reads, 0);

  const missing = await app.inject({ method: "GET", url: "/funnel-management/catalog" });
  assert.equal(missing.statusCode, 401);
  await app.close();
});

test("an enabled catalog projects identity and the plan does not publish", async () => {
  const app = Fastify({ logger: false });
  await app.register(adminFunnelManagementRoutes, {
    env: { SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED: "true" },
    listFunnels: async () => ({ ok: true, items: [ROW], nextCursor: null }),
  });
  process.env.ADMIN_API_KEY = ADMIN_KEY;

  const catalog = await app.inject({
    method: "GET",
    url: "/funnel-management/catalog",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(catalog.statusCode, 200);
  const catalogBody = catalog.json() as {
    items: Array<{ providerFunnelId: string; attribution: { countsAvailable: boolean } }>;
  };
  assert.equal(catalogBody.items[0]?.providerFunnelId, ROW.providerFunnelId);
  assert.equal(catalogBody.items[0]?.attribution.countsAvailable, false);

  const plan = await app.inject({
    method: "POST",
    url: "/funnel-management/duplication-plan",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: PLAN_BODY,
  });
  assert.equal(plan.statusCode, 200);
  const planBody = plan.json() as {
    plan: {
      executable: boolean;
      publiclyAccessible: boolean;
      providerFunnelId: string | null;
      publicRoute: string;
      lifecycle: string;
    };
  };
  assert.equal(planBody.plan.executable, false);
  assert.equal(planBody.plan.publiclyAccessible, false);
  assert.equal(planBody.plan.providerFunnelId, null);
  assert.equal(planBody.plan.lifecycle, "draft");
  assert.equal(planBody.plan.publicRoute, "go.example.com/learn-sample-copy");
  assert.equal(JSON.stringify(planBody).includes(ROW.providerFunnelId!), false);

  const extra = await app.inject({
    method: "POST",
    url: "/funnel-management/duplication-plan",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: { ...PLAN_BODY, credentials: "do-not-copy" },
  });
  assert.equal(extra.statusCode, 400);
  await app.close();
});
