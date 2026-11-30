import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";

import { signStaffAssertion, STAFF_ASSERTION_HEADER } from "@sa360/shared/staff-assertion";

import { SHARED_ADMIN_ACTOR as ONBOARDING_ACTOR } from "./onboarding-staff-actor.js";
import { registerMarketingOperatorScope, SHARED_ADMIN_ACTOR } from "./marketing-operator-scope.js";

const SECRET = "marketing-operator-scope-secret-32-chars";
const PRINCIPAL = "c123456789012345678901234";
const ADMIN = "cabcdefghijklmnopqrstuvwx";

function token(staffPrincipalId: string, secret = SECRET): string {
  return signStaffAssertion({ staffPrincipalId, secret }).token;
}

async function appFor(loadPermissions: (id: string) => Promise<string[] | "unavailable">, env: NodeJS.ProcessEnv = {}) {
  const app = Fastify({ logger: false });
  let reached = 0;
  registerMarketingOperatorScope(app, {
    env: { SA360_STAFF_ASSERTION_SECRET: SECRET, ...env },
    loadPermissions,
  });
  app.get("/admin/v1/marketing/access", async () => {
    reached += 1;
    return { ok: true, reached };
  });
  app.put("/admin/v1/marketing/landing-pages/aged-vet-leads/draft", async () => {
    reached += 1;
    return { ok: true, reached };
  });
  app.post("/admin/v1/marketing/landing-pages/aged-vet-leads/publish", async () => {
    reached += 1;
    return { ok: true, reached };
  });
  app.get("/admin/v1/clients", async () => {
    reached += 1;
    return { ok: true, reached };
  });
  return {
    app,
    reached: () => reached,
  };
}

test("the shared admin actor name matches the onboarding actor", () => {
  assert.equal(SHARED_ADMIN_ACTOR, ONBOARDING_ACTOR);
  assert.equal(SHARED_ADMIN_ACTOR, "ADMIN");
});

test("marketing operator, admin, manager, forged, and revoked assertions stay in scope", async () => {
  const permissions = new Map<string, string[]>([
    [PRINCIPAL, ["marketing_operator"]],
    [ADMIN, ["admin_coc"]],
  ]);
  const { app } = await appFor(async (id) => permissions.get(id) ?? []);

  const operator = { [STAFF_ASSERTION_HEADER]: token(PRINCIPAL) };
  const allowed = await app.inject({ method: "GET", url: "/admin/v1/marketing/access?export=leads", headers: operator });
  assert.equal(allowed.statusCode, 200);
  assert.equal(JSON.stringify(allowed.json()).includes("leads"), false);

  const draft = await app.inject({
    method: "PUT",
    url: "/admin/v1/marketing/landing-pages/aged-vet-leads/draft",
    headers: operator,
  });
  assert.equal(draft.statusCode, 200);

  const publish = await app.inject({
    method: "POST",
    url: "/admin/v1/marketing/landing-pages/aged-vet-leads/publish",
    headers: operator,
  });
  assert.equal(publish.statusCode, 403);

  const clients = await app.inject({ method: "GET", url: "/admin/v1/clients", headers: operator });
  assert.equal(clients.statusCode, 403);
  assert.equal(clients.json().error, "forbidden");

  const admin = await app.inject({
    method: "GET",
    url: "/admin/v1/clients",
    headers: { [STAFF_ASSERTION_HEADER]: token(ADMIN) },
  });
  assert.equal(admin.statusCode, 200);

  const manager = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { [STAFF_ASSERTION_HEADER]: token("cmanager12345678901234567") },
  });
  assert.equal(manager.statusCode, 403);

  const managerClients = await app.inject({
    method: "GET",
    url: "/admin/v1/clients",
    headers: { [STAFF_ASSERTION_HEADER]: token("cmanager12345678901234567") },
  });
  assert.equal(managerClients.statusCode, 200);

  const forged = await app.inject({
    method: "GET",
    url: "/admin/v1/marketing/access",
    headers: { [STAFF_ASSERTION_HEADER]: token(PRINCIPAL, "wrong-secret-that-is-still-32-characters") },
  });
  assert.equal(forged.statusCode, 401);

  const open = await app.inject({ method: "GET", url: "/admin/v1/clients" });
  assert.equal(open.statusCode, 200);

  permissions.set(PRINCIPAL, []);
  const revoked = await app.inject({ method: "GET", url: "/admin/v1/marketing/access", headers: operator });
  assert.equal(revoked.statusCode, 403);
  await app.close();
});

test("publish opens only when the flag is exactly true", async () => {
  const { app } = await appFor(async () => ["marketing_operator"], {
    SA360_MARKETING_OPERATOR_PUBLISH_ENABLED: "true",
  });
  const headers = { [STAFF_ASSERTION_HEADER]: token(PRINCIPAL) };
  const publish = await app.inject({
    method: "POST",
    url: "/admin/v1/marketing/landing-pages/aged-vet-leads/publish",
    headers,
  });
  assert.equal(publish.statusCode, 200);
  await app.close();

  const almost = await appFor(async () => ["marketing_operator"], {
    SA360_MARKETING_OPERATOR_PUBLISH_ENABLED: "TRUE",
  });
  const denied = await almost.app.inject({
    method: "POST",
    url: "/admin/v1/marketing/landing-pages/aged-vet-leads/publish",
    headers,
  });
  assert.equal(denied.statusCode, 403);
  await almost.app.close();
});
