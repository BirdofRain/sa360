import assert from "node:assert/strict";
import test from "node:test";

import {
  resolveAdminCocRouteGate,
  type AdminCocRouteGateDecision,
  type AdminCocRouteGateInput,
} from "./admin-coc-route-gate.ts";

const PREVIEW = "/team-workspace/client_north/portal-preview/leads/lead_1";

const UNAUTH: Omit<AdminCocRouteGateInput, "pathname"> = {
  host: "admin.example",
  marketingHostsEnv: "preview.example",
  adminPasswordConfigured: true,
  hasAdminSession: false,
  hasValidPortalSession: false,
  clientPortalLiveConfigured: true,
  frontOfficeDevPreview: false,
  portalAccessQuery: false,
};

function decision(
  base: Omit<AdminCocRouteGateInput, "pathname">,
  pathname: string
): AdminCocRouteGateDecision {
  return resolveAdminCocRouteGate({ ...base, pathname });
}

test("workspace staff and admins can open a client portal preview URL", () => {
  assert.deepEqual(decision({ ...UNAUTH, staffAccess: "workspace" }, PREVIEW), {
    kind: "allow",
    attachAgentWorkspaceCsp: false,
  });
  assert.deepEqual(decision({ ...UNAUTH, hasAdminSession: true }, PREVIEW), {
    kind: "allow",
    attachAgentWorkspaceCsp: false,
  });
});

test("signed-out users and customer sessions cannot open staff preview URLs", () => {
  assert.deepEqual(decision(UNAUTH, PREVIEW), {
    kind: "redirect",
    pathname: "/login",
    next: PREVIEW,
  });
  assert.deepEqual(decision({ ...UNAUTH, hasValidPortalSession: true }, PREVIEW), {
    kind: "redirect",
    pathname: "/login",
    next: PREVIEW,
  });
});

test("observers cannot open a staff preview URL", () => {
  assert.deepEqual(
    decision({ ...UNAUTH, hasAdminSession: true, adminSessionRole: "SA360_OBSERVER" }, PREVIEW),
    { kind: "forbidden", surface: "document" }
  );
});
