import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";

import { adminSourceFunnelSettingsRoutes } from "./admin-source-funnel-settings.js";
import { publicFunnelOperatorSettingsRoutes } from "./public-funnel-operator-settings.js";

const HEADER = "x-sa360-admin-key";

async function buildAdminApp() {
  const app = Fastify({ logger: false });
  await app.register(adminSourceFunnelSettingsRoutes, { prefix: "/admin/v1" });
  return app;
}

async function buildPublicApp() {
  const app = Fastify({ logger: false });
  await app.register(publicFunnelOperatorSettingsRoutes, { prefix: "/public/v1" });
  return app;
}

test("PUT operator-settings → 401 without admin key", async () => {
  const prev = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = "funnel-settings-secret";
  const app = await buildAdminApp();
  const res = await app.inject({
    method: "PUT",
    url: "/admin/v1/source-funnels/sf_test/operator-settings",
    payload: { expectedRevision: 1, schedulingUrl: null, ctaEnabled: false, ctaLabel: null },
  });
  assert.equal(res.statusCode, 401);
  await app.close();
  if (prev !== undefined) process.env.ADMIN_API_KEY = prev;
  else delete process.env.ADMIN_API_KEY;
});

test("PUT operator-settings → 404 when feature flag off", async () => {
  const prevKey = process.env.ADMIN_API_KEY;
  const prevFlag = process.env.SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED;
  process.env.ADMIN_API_KEY = "funnel-settings-secret";
  delete process.env.SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED;
  const app = await buildAdminApp();
  const res = await app.inject({
    method: "PUT",
    headers: { [HEADER]: "funnel-settings-secret" },
    url: "/admin/v1/source-funnels/sf_test/operator-settings",
    payload: { expectedRevision: 1, schedulingUrl: null, ctaEnabled: false, ctaLabel: null },
  });
  assert.equal(res.statusCode, 404);
  const body = res.json() as { error?: string };
  assert.equal(body.error, "funnel_operator_settings_disabled");
  await app.close();
  if (prevKey !== undefined) process.env.ADMIN_API_KEY = prevKey;
  else delete process.env.ADMIN_API_KEY;
  if (prevFlag !== undefined) process.env.SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED = prevFlag;
});

test("GET public funnel-operator-settings → 400 when both identifiers missing", async () => {
  const app = await buildPublicApp();
  const res = await app.inject({ method: "GET", url: "/public/v1/funnel-operator-settings" });
  assert.equal(res.statusCode, 400);
  await app.close();
});