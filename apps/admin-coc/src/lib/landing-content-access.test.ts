import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { ADMIN_COC_ROLE_ADMIN, ADMIN_COC_ROLE_OBSERVER } from "./admin-coc-observer-access.ts";
import { resolveAdminCocRouteGate, type AdminCocRouteGateInput } from "./admin-coc-route-gate.ts";

function gate(pathname: string, overrides: Partial<AdminCocRouteGateInput> = {}) {
  return resolveAdminCocRouteGate({
    pathname,
    adminPasswordConfigured: true,
    hasAdminSession: false,
    hasValidPortalSession: false,
    clientPortalLiveConfigured: true,
    frontOfficeDevPreview: false,
    portalAccessQuery: false,
    staffAccess: "none",
    ...overrides,
  });
}

test("only an admin session can open the landing editor and preview", () => {
  for (const pathname of ["/marketing/landing", "/marketing/landing-preview"]) {
    assert.equal(gate(pathname, { hasAdminSession: true, adminSessionRole: ADMIN_COC_ROLE_ADMIN }).kind, "allow");
    assert.deepEqual(gate(pathname, { hasAdminSession: true, adminSessionRole: ADMIN_COC_ROLE_OBSERVER }), {
      kind: "forbidden",
      surface: "document",
    });
    assert.equal(gate(pathname, { staffAccess: "workspace" }).kind, "redirect");
    assert.equal(gate(pathname, { staffAccess: "limited" }).kind, "redirect");
    assert.equal(gate(pathname, { hasValidPortalSession: true }).kind, "redirect");
    assert.equal(gate(pathname).kind, "redirect");
  }
});

test("the public landing loader is server-only and reads published copy", () => {
  const src = fs.readFileSync(new URL("./public-site/load-published-landing.ts", import.meta.url), "utf8");
  assert.match(src, /import "server-only"/);
  assert.match(src, /\/published/);
  assert.doesNotMatch(src, /\/draft/);
  assert.doesNotMatch(src, /NEXT_PUBLIC_/);
});
