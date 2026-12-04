import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";

const moduleLoader = module as unknown as {
  _load: (request: string, parent: NodeModule, isMain: boolean) => unknown;
};
const originalLoad = moduleLoader._load;
moduleLoader._load = function (request: string, parent: NodeModule, isMain: boolean) {
  if (request === "server-only") return {};
  return originalLoad.call(this, request, parent, isMain);
};

const SESSION_SECRET = "client-search-session-secret-32";

test("the staff search action denies signed-out, customer, and observer sessions before reading clients", async () => {
  const previous = {
    password: process.env.ADMIN_COC_PASSWORD,
    secret: process.env.ADMIN_COC_SESSION_SECRET,
    base: process.env.NEXT_PUBLIC_SA360_API_BASE_URL,
    key: process.env.SA360_ADMIN_API_KEY,
  };
  process.env.ADMIN_COC_PASSWORD = "operator-password";
  process.env.ADMIN_COC_SESSION_SECRET = SESSION_SECRET;
  process.env.NEXT_PUBLIC_SA360_API_BASE_URL = "http://127.0.0.1:9";
  process.env.SA360_ADMIN_API_KEY = "local-test-admin-key";

  const session = await import("../../lib/admin-coc-session.ts");
  const guard = await import("../../lib/admin-coc-session-guard.ts");
  const { ADMIN_COC_ROLE_OBSERVER } = await import("../../lib/admin-coc-observer-access.ts");
  const { loadStaffClientSearchIndexAction } = await import("./client-search.ts");
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    calls.push(String(input));
    return new Response(
      JSON.stringify({
        ok: true,
        count: 1,
        items: [
          {
            clientAccountId: "diego_martinez_lozada",
            clientDisplayName: "Diego Martinez Lozada",
            status: "active",
            portalEnabled: false,
            portalLoginEmail: "secret@example.com",
            notes: "do-not-match-notes",
            primaryNicheKeys: [],
            primaryProductTypes: [],
            hasGhlDestination: true,
            destinationSubaccountIdGhl: "loc_lozada_77",
            ghlLocationName: "Lozada Agency",
            updatedAt: "2020-01-01T00:00:00.000Z",
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;

  try {
    guard.useAdminCocTestSessionCookie(undefined);
    guard.useStaffAdminCocTestDecision(undefined);
    await assert.rejects(() => loadStaffClientSearchIndexAction(), /login|NEXT_REDIRECT|redirect/i);
    assert.deepEqual(calls, []);

    const observer = session.createAdminCocSessionToken(undefined, SESSION_SECRET, ADMIN_COC_ROLE_OBSERVER);
    assert.ok(observer);
    guard.useAdminCocTestSessionCookie(observer);
    const observerResult = await loadStaffClientSearchIndexAction();
    assert.equal(observerResult.ok, false);
    if (observerResult.ok) return;
    assert.match(observerResult.error, /do not have access/);
    assert.equal(JSON.stringify(observerResult).includes("diego_martinez_lozada"), false);
    assert.deepEqual(calls, []);

    guard.useAdminCocTestSessionCookie(undefined);
    guard.useStaffAdminCocTestDecision("workspace");
    const workspace = await loadStaffClientSearchIndexAction();
    assert.equal(workspace.ok, true);
    if (!workspace.ok) return;
    assert.equal(workspace.items[0]?.href, "/team-workspace/diego_martinez_lozada");
    assert.deepEqual(Object.keys(workspace.items[0] ?? {}).sort(), [
      "clientAccountId",
      "clientDisplayName",
      "destinationSubaccountIdGhl",
      "ghlLocationName",
      "href",
    ]);
    assert.equal(JSON.stringify(workspace).includes("secret@example.com"), false);
    assert.equal(JSON.stringify(workspace).includes("do-not-match-notes"), false);
    assert.equal(calls.length, 1);
    assert.match(calls[0] ?? "", /\/admin\/v1\/clients$/);
  } finally {
    globalThis.fetch = originalFetch;
    guard.useAdminCocTestSessionCookie(undefined);
    guard.useStaffAdminCocTestDecision(undefined);
    restore("ADMIN_COC_PASSWORD", previous.password);
    restore("ADMIN_COC_SESSION_SECRET", previous.secret);
    restore("NEXT_PUBLIC_SA360_API_BASE_URL", previous.base);
    restore("SA360_ADMIN_API_KEY", previous.key);
  }
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}
