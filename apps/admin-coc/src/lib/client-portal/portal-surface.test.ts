import assert from "node:assert/strict";
import test from "node:test";

import {
  portalSurfaceAllowsAction,
  portalSurfacePath,
  teamPortalPreviewBase,
  teamPortalPreviewExit,
} from "./portal-surface.ts";

test("customer paths stay on /portal when no preview base is set", () => {
  assert.equal(portalSurfacePath(undefined, "/portal"), "/portal");
  assert.equal(portalSurfacePath("/portal", "/portal/leads?status=delivered"), "/portal/leads?status=delivered");
  assert.equal(portalSurfacePath("/portal/", "/portal/orders/ord_1"), "/portal/orders/ord_1");
});

test("preview rebases portal links and keeps two clients apart", () => {
  const north = teamPortalPreviewBase("client_north");
  const south = teamPortalPreviewBase("client_south");
  assert.equal(portalSurfacePath(north, "/portal"), "/team-workspace/client_north/portal-preview");
  assert.equal(
    portalSurfacePath(north, "/portal/leads/lead_1?status=all"),
    "/team-workspace/client_north/portal-preview/leads/lead_1?status=all"
  );
  assert.equal(portalSurfacePath(south, "/portal/orders"), "/team-workspace/client_south/portal-preview/orders");
  assert.equal(teamPortalPreviewExit("client_north"), "/team-workspace/client_north");
  assert.notEqual(portalSurfacePath(north, "/portal/orders/ord_1"), portalSurfacePath(south, "/portal/orders/ord_1"));
});

test("unsafe bases fall back to the customer portal", () => {
  assert.equal(portalSurfacePath("//evil.example", "/portal/leads"), "/portal/leads");
  assert.equal(portalSurfacePath("https://evil.example", "/portal"), "/portal");
  assert.equal(portalSurfacePath("/team/../admin", "/portal/account"), "/portal/account");
});

test("read-only preview blocks downloads and new orders only", () => {
  assert.equal(portalSurfaceAllowsAction("/api/client-portal/orders/a/exports/b/download", true), false);
  assert.equal(portalSurfaceAllowsAction("/portal/orders/new", true), false);
  assert.equal(portalSurfaceAllowsAction("/portal/orders/ord_1", true), true);
  assert.equal(portalSurfaceAllowsAction("/api/client-portal/orders/a/exports/b/download", false), true);
});
