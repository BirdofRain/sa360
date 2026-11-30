import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";

import { verifyStaffAssertion } from "@sa360/shared/staff-assertion";

const moduleLoader = module as unknown as {
  _load: (request: string, parent: NodeModule, isMain: boolean) => unknown;
};
const originalLoad = moduleLoader._load;
moduleLoader._load = function (request: string, parent: NodeModule, isMain: boolean) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};

const SESSION_SECRET = "admin-coc-session-secret-32b";
const ASSERTION_SECRET = "marketing-operator-bff-secret-32b";
const PRINCIPAL = "c123456789012345678901234";
const ACCESS = "/admin/v1/marketing/access";

function isNextRedirect(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

test("marketing operator API calls stay on the allowlist and name the principal", async () => {
  const previous = snapshotEnv();
  process.env.ADMIN_COC_PASSWORD = "operator-password";
  process.env.ADMIN_COC_SESSION_SECRET = SESSION_SECRET;
  process.env.NEXT_PUBLIC_SA360_API_BASE_URL = "https://api.example.test";
  process.env.SA360_ADMIN_API_KEY = "test-admin-key";
  process.env.SA360_STAFF_ASSERTION_SECRET = ASSERTION_SECRET;
  delete process.env.SA360_MARKETING_OPERATOR_PUBLISH_ENABLED;
  const guard = await import("./admin-coc-session-guard.ts");
  const api = await import("./admin-api/server.ts");
  const calls: Array<{ url: string; headers: Headers }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), headers: new Headers(init?.headers) });
    return new Response(JSON.stringify({ ok: true, contractVersion: "marketing_operator_access_v1" }), { status: 200 });
  }) as typeof fetch;
  try {
    guard.useAdminCocTestSessionCookie(undefined);
    guard.useStaffAdminCocTestDecision("marketing");

    const clients = await api.adminRequestJson("GET", "/admin/v1/clients");
    assert.equal(clients.ok, false);
    if (!clients.ok) assert.equal(clients.status, 403);
    assert.equal(calls.length, 0);

    const publish = await api.adminRequestJson(
      "POST",
      "/admin/v1/marketing/landing-pages/aged-vet-leads/publish"
    );
    assert.equal(publish.ok, false);
    if (!publish.ok) assert.equal(publish.status, 403);
    assert.equal(calls.length, 0);

    const access = await api.adminRequestJson("GET", ACCESS);
    assert.equal(access.ok, true);
    const assertion = calls[0]?.headers.get("x-sa360-staff-assertion");
    assert.ok(assertion);
    const verified = verifyStaffAssertion(assertion ?? "", { secret: ASSERTION_SECRET });
    assert.equal(verified.ok, true);
    if (verified.ok) assert.equal(verified.claims.sub, PRINCIPAL);
    assert.equal(calls[0]?.headers.get("x-sa360-admin-key"), "test-admin-key");

    guard.useStaffAdminCocTestDecision("workspace");
    calls.length = 0;
    const manager = await api.adminRequestJson("GET", ACCESS);
    assert.equal(manager.ok, false);
    if (!manager.ok) assert.equal(manager.status, 403);
    assert.equal(calls.length, 0);

    guard.useStaffAdminCocTestDecision("workspace_marketing");
    const both = await api.adminRequestJson("GET", ACCESS);
    assert.equal(both.ok, true);
    const bothAssertion = verifyStaffAssertion(calls[0]?.headers.get("x-sa360-staff-assertion") ?? "", {
      secret: ASSERTION_SECRET,
    });
    assert.equal(bothAssertion.ok, true);

    guard.useStaffAdminCocTestDecision("admin");
    calls.length = 0;
    const admin = await api.adminRequestJson("GET", "/admin/v1/clients");
    assert.equal(admin.ok, true);
    assert.equal(calls[0]?.headers.get("x-sa360-staff-assertion"), null);

    const marketingAdmin = await api.adminRequestJson("GET", ACCESS);
    const named = verifyStaffAssertion(calls[1]?.headers.get("x-sa360-staff-assertion") ?? "", {
      secret: ASSERTION_SECRET,
    });
    assert.equal(marketingAdmin.ok, true);
    assert.equal(named.ok, true);
    if (named.ok) assert.equal(named.claims.sub, PRINCIPAL);

    const session = await import("./admin-coc-session.ts");
    const observer = session.createAdminCocSessionToken(undefined, SESSION_SECRET, "SA360_OBSERVER");
    guard.useStaffAdminCocTestDecision(undefined);
    guard.useAdminCocTestSessionCookie(observer ?? undefined);
    calls.length = 0;
    const observerCall = await api.adminRequestJson("GET", ACCESS);
    assert.equal(observerCall.ok, false);
    if (!observerCall.ok) assert.equal(observerCall.status, 403);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = original;
    guard.useStaffAdminCocTestDecision(undefined);
    guard.useAdminCocTestSessionCookie(undefined);
    restoreEnv(previous);
  }
});

test("requireMarketingOperatorAccess accepts the operator and rejects a team manager", async () => {
  process.env.ADMIN_COC_PASSWORD = "operator-password";
  process.env.ADMIN_COC_SESSION_SECRET = SESSION_SECRET;
  const guard = await import("./admin-coc-session-guard.ts");
  guard.useAdminCocTestSessionCookie(undefined);
  guard.useStaffAdminCocTestDecision("marketing");
  try {
    const allowed = await guard.requireMarketingOperatorAccess();
    assert.equal(allowed.staffPrincipalId, PRINCIPAL);
    guard.useStaffAdminCocTestDecision("workspace");
    await assert.rejects(() => guard.requireMarketingOperatorAccess(), (error: unknown) => {
      assert.equal(error instanceof guard.AdminCocForbiddenError, true);
      return true;
    });
    guard.useStaffAdminCocTestDecision("limited");
    await assert.rejects(() => guard.requireMarketingOperatorAccess(), isNextRedirect);
    guard.useStaffAdminCocTestDecision(undefined);
    await assert.rejects(() => guard.requireMarketingOperatorAccess(), isNextRedirect);
  } finally {
    guard.useStaffAdminCocTestDecision(undefined);
    guard.useAdminCocTestSessionCookie(undefined);
  }
});

function snapshotEnv(): NodeJS.ProcessEnv {
  return { ...process.env };
}

function restoreEnv(previous: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in previous)) delete process.env[key];
  }
  Object.assign(process.env, previous);
}
