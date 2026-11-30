import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";

import { signStaffAssertion, STAFF_ASSERTION_HEADER } from "@sa360/shared/staff-assertion";

import { registerMarketingOperatorScope } from "../lib/marketing-operator-scope.js";
import { adminMarketingAccessRoutes } from "./admin-marketing-access.js";

const SECRET = "marketing-access-route-secret-32-chars";
const ADMIN_KEY = "marketing-access-admin-key";
const OPERATOR = "c123456789012345678901234";
const ADMIN = "cabcdefghijklmnopqrstuvwx";

function token(staffPrincipalId: string): string {
  return signStaffAssertion({ staffPrincipalId, secret: SECRET }).token;
}

async function build(loadPermissions: (id: string) => Promise<string[] | "unavailable">) {
  const previousKey = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  const app = Fastify({ logger: false });
  const env = { SA360_STAFF_ASSERTION_SECRET: SECRET };
  registerMarketingOperatorScope(app, { env, loadPermissions });
  await app.register(adminMarketingAccessRoutes, { prefix: "/admin/v1", env, loadPermissions });
  return {
    app,
    async close() {
      await app.close();
      if (previousKey === undefined) delete process.env.ADMIN_API_KEY;
      else process.env.ADMIN_API_KEY = previousKey;
    },
  };
}

test("marketing access returns the matrix and the named actor", async () => {
  const { app, close } = await build(async (id) => (id === ADMIN ? ["admin_coc"] : ["marketing_operator"]));

  const shared = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(shared.statusCode, 200);
  assert.equal(shared.json().actor, "ADMIN");
  assert.equal(shared.json().contractVersion, "marketing_operator_access_v1");
  assert.equal(shared.json().countsAvailable, false);
  assert.equal(shared.json().publishEnabled, false);
  assert.equal(JSON.stringify(shared.json()).includes("@"), false);

  const missing = await app.inject({ method: "GET", url: "/admin/v1/marketing/access" });
  assert.equal(missing.statusCode, 401);

  const operator = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { [STAFF_ASSERTION_HEADER]: token(OPERATOR) },
  });
  assert.equal(operator.statusCode, 200);
  assert.equal(operator.json().actor, OPERATOR);
  assert.equal(operator.json().capabilities.includes("view_authorized_funnels"), true);
  assert.equal(operator.json().denied.includes("client_lead_exports"), true);

  const admin = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { [STAFF_ASSERTION_HEADER]: token(ADMIN) },
  });
  assert.equal(admin.statusCode, 200);
  assert.equal(admin.json().actor, ADMIN);

  const observer = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { "x-sa360-admin-key": ADMIN_KEY, "x-sa360-admin-role": "SA360_OBSERVER" },
  });
  assert.equal(observer.statusCode, 403);

  const portal = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { "x-sa360-admin-key": ADMIN_KEY, "x-sa360-client-portal-key": "portal-key" },
  });
  assert.equal(portal.statusCode, 403);
  await close();
});
