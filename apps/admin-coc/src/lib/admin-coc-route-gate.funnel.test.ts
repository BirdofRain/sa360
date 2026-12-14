import assert from "node:assert/strict";
import test from "node:test";

import { resolveAdminCocRouteGate, type AdminCocRouteGateInput } from "./admin-coc-route-gate.ts";

function base(overrides: Partial<AdminCocRouteGateInput>): AdminCocRouteGateInput {
  return {
    pathname: "/",
    adminPasswordConfigured: true,
    hasAdminSession: false,
    hasValidPortalSession: false,
    clientPortalLiveConfigured: false,
    frontOfficeDevPreview: false,
    portalAccessQuery: false,
    ...overrides,
  };
}

const FUNNEL = { funnelHostsEnv: "fex-demo.localhost", funnelEngineEnabled: true, host: "fex-demo.localhost" } as const;

test("funnel host serves /funnel/** without any session and without touching admin gates", () => {
  assert.deepEqual(resolveAdminCocRouteGate(base({ ...FUNNEL, pathname: "/funnel/fex-poc" })), {
    kind: "allow",
    attachAgentWorkspaceCsp: false,
  });
  assert.deepEqual(resolveAdminCocRouteGate(base({ ...FUNNEL, pathname: "/" })), {
    kind: "rewrite",
    pathname: "/funnel/default",
  });
});

test("funnel host 404s admin, portal, and buyer routes even with an admin session", () => {
  for (const pathname of ["/portal", "/action-center", "/login", "/api/client-portal/me", "/agent-workspace"]) {
    assert.deepEqual(resolveAdminCocRouteGate(base({ ...FUNNEL, pathname, hasAdminSession: true })), { kind: "not-found" }, pathname);
  }
});

test("flag off: the funnel host and /funnel/** are 404 for everyone", () => {
  for (const hasAdminSession of [false, true]) {
    assert.deepEqual(
      resolveAdminCocRouteGate(base({ ...FUNNEL, funnelEngineEnabled: false, pathname: "/funnel/fex-poc", hasAdminSession })),
      { kind: "not-found" }
    );
  }
  assert.deepEqual(
    resolveAdminCocRouteGate(base({ host: "admin.example", pathname: "/funnel/fex-poc", funnelEngineEnabled: false })),
    { kind: "not-found" }
  );
});

test("with nothing configured, every existing decision is unchanged", () => {
  const cases: Array<Partial<AdminCocRouteGateInput>> = [
    { pathname: "/", host: "admin.example" },
    { pathname: "/action-center", host: "admin.example" },
    { pathname: "/action-center", host: "admin.example", hasAdminSession: true },
    { pathname: "/portal", host: "admin.example" },
    { pathname: "/login", host: "admin.example" },
    { pathname: "/", host: "agedvetleads.example", marketingHostsEnv: "agedvetleads.example" },
    { pathname: "/dev", host: "agedvetleads.example", marketingHostsEnv: "agedvetleads.example" },
  ];
  for (const overrides of cases) {
    const without = resolveAdminCocRouteGate(base(overrides));
    const withExplicitOff = resolveAdminCocRouteGate(base({ ...overrides, funnelHostsEnv: undefined, funnelEngineEnabled: false }));
    assert.deepEqual(withExplicitOff, without, JSON.stringify(overrides));
  }
});

test("a marketing host is unaffected by the funnel host allowlist", () => {
  const decision = resolveAdminCocRouteGate(
    base({
      pathname: "/",
      host: "agedvetleads.example",
      marketingHostsEnv: "agedvetleads.example",
      funnelHostsEnv: "fex-demo.localhost",
      funnelEngineEnabled: true,
    })
  );
  assert.deepEqual(decision, { kind: "rewrite", pathname: "/get-started" });
});
