import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";

import { AdminCocAccessProvider } from "@/components/auth/admin-coc-access";
import { ADMIN_COC_ROLE_OBSERVER } from "@/lib/admin-coc-observer-access";
import { OBSERVER_DOCUMENT_PATHS } from "@/lib/admin-coc-observer-access";

const navState = { pathname: "/" };

const originalLoad = (module as NodeModule & { _load: typeof module._load })._load;
(module as NodeModule & { _load: typeof module._load })._load = function (
  request: string,
  parent: NodeModule,
  isMain: boolean
) {
  if (request === "next/navigation") {
    return {
      usePathname: () => navState.pathname,
      useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let SidebarNav: typeof import("./sidebar-nav.tsx").SidebarNav;

test.before(async () => {
  process.env.NEXT_PUBLIC_SA360_SUPPORT_TICKETS_ENABLED = "false";
  process.env.NEXT_PUBLIC_SA360_BULK_SOURCE_IMPORTS_ENABLED = "false";
  delete process.env.NEXT_PUBLIC_SA360_TEAM_WORKSPACE_ENABLED;
  ({ SidebarNav } = await import("./sidebar-nav.tsx"));
});

test.afterEach(() => {
  cleanup();
  navState.pathname = "/";
});

test("admin sidebar shows Team and keeps Admin Tools collapsed", () => {
  render(<SidebarNav />);

  assert.equal(screen.getByRole("link", { name: "Orders" }).getAttribute("href"), "/orders");
  assert.equal(screen.getByRole("link", { name: "Clients & Subaccounts" }).getAttribute("href"), "/clients");
  assert.equal(screen.queryByRole("link", { name: "Review Queue" }), null);
  assert.equal(screen.queryByRole("link", { name: "Feature Flags" }), null);

  const toggle = screen.getByRole("button", { name: "Admin Tools" });
  assert.equal(toggle.getAttribute("aria-expanded"), "false");

  fireEvent.click(toggle);
  assert.equal(screen.getByRole("link", { name: "Feature Flags" }).getAttribute("href"), "/flags");
  assert.equal(screen.getByRole("link", { name: "Front Office" }).getAttribute("href"), "/front-office");
  assert.equal(screen.queryByRole("link", { name: "Review Queue" }), null);
});

test("admin tools expand for an open admin page and orders stay the active orders link", () => {
  navState.pathname = "/orders";
  const { unmount } = render(<SidebarNav />);
  const orders = screen.getByRole("link", { name: "Orders" });
  assert.equal(orders.getAttribute("href"), "/orders");
  assert.equal(orders.getAttribute("aria-current"), "page");
  assert.equal(screen.getByRole("button", { name: "Admin Tools" }).getAttribute("aria-expanded"), "false");
  unmount();

  navState.pathname = "/flags";
  render(<SidebarNav />);
  assert.equal(screen.getByRole("button", { name: "Admin Tools" }).getAttribute("aria-expanded"), "true");
  assert.equal(screen.getByRole("link", { name: "Feature Flags" }).getAttribute("aria-current"), "page");
  assert.equal(screen.getByRole("link", { name: "Front Office" }).getAttribute("aria-current"), null);
});

test("team orders does not also mark the Front Office link active", () => {
  navState.pathname = "/orders";
  render(<SidebarNav />);
  fireEvent.click(screen.getByRole("button", { name: "Admin Tools" }));
  assert.equal(screen.getByRole("link", { name: "Orders" }).getAttribute("aria-current"), "page");
  assert.equal(screen.getByRole("link", { name: "Front Office" }).getAttribute("aria-current"), null);
});

test("the front office order list marks Front Office and not Team Orders", () => {
  navState.pathname = "/front-office/orders";
  render(<SidebarNav />);
  assert.equal(screen.getByRole("button", { name: "Admin Tools" }).getAttribute("aria-expanded"), "true");
  assert.equal(screen.getByRole("link", { name: "Orders" }).getAttribute("aria-current"), null);
  assert.equal(screen.getByRole("link", { name: "Front Office" }).getAttribute("aria-current"), "page");
});

test("observer sidebar is the existing allowlist and has no admin groups", () => {
  navState.pathname = "/webhooks";
  render(
    <AdminCocAccessProvider role={ADMIN_COC_ROLE_OBSERVER}>
      <SidebarNav />
    </AdminCocAccessProvider>
  );

  assert.equal(screen.queryByRole("button", { name: "Admin Tools" }), null);
  assert.equal(screen.queryByText("Team"), null);
  assert.equal(screen.queryByRole("link", { name: "Orders" }), null);
  assert.equal(screen.queryByRole("link", { name: "Clients & Subaccounts" }), null);
  assert.equal(screen.queryByRole("link", { name: "Fulfillment Ops" }), null);
  assert.equal(screen.queryByRole("link", { name: "Review Queue" }), null);

  const links = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
  assert.equal(links.length, OBSERVER_DOCUMENT_PATHS.length);
  assert.deepEqual([...links].sort(), [...OBSERVER_DOCUMENT_PATHS].sort());
  assert.equal(screen.getByRole("link", { name: "Webhook Monitor" }).getAttribute("aria-current"), "page");
  assert.equal(screen.queryByRole("link", { name: "Team Workspace" }), null);
});

test("marketing navigation shows Marketing and hides Admin C.O.C. links", () => {
  navState.pathname = "/marketing";
  render(<SidebarNav navigation="marketing" />);
  assert.equal(screen.getByRole("link", { name: "Marketing" }).getAttribute("href"), "/marketing");
  assert.equal(screen.getByRole("link", { name: "Marketing" }).getAttribute("aria-current"), "page");
  assert.equal(screen.queryByRole("link", { name: "Clients & Subaccounts" }), null);
  assert.equal(screen.queryByRole("link", { name: "Orders" }), null);
  assert.equal(screen.queryByRole("link", { name: "Team Management" }), null);
  assert.equal(screen.queryByRole("link", { name: "Team Workspace" }), null);
  assert.equal(screen.queryByRole("button", { name: "Admin Tools" }), null);
});

test("workspace plus marketing shows both homes and no admin tools", () => {
  process.env.NEXT_PUBLIC_SA360_TEAM_WORKSPACE_ENABLED = "true";
  navState.pathname = "/team-workspace";
  render(<SidebarNav navigation="workspace_marketing" />);
  assert.equal(screen.getByRole("link", { name: "Team Workspace" }).getAttribute("href"), "/team-workspace");
  assert.equal(screen.getByRole("link", { name: "Marketing" }).getAttribute("href"), "/marketing");
  assert.equal(screen.queryByRole("link", { name: "Clients & Subaccounts" }), null);
  assert.equal(screen.queryByRole("button", { name: "Admin Tools" }), null);
  delete process.env.NEXT_PUBLIC_SA360_TEAM_WORKSPACE_ENABLED;
});

test("team workspace appears in the team group only when its flag is exact true", () => {
  process.env.NEXT_PUBLIC_SA360_TEAM_WORKSPACE_ENABLED = "true";
  const shown = render(<SidebarNav />);
  assert.equal(screen.getByRole("link", { name: "Team Workspace" }).getAttribute("href"), "/team-workspace");
  shown.unmount();

  process.env.NEXT_PUBLIC_SA360_TEAM_WORKSPACE_ENABLED = "yes";
  render(<SidebarNav />);
  assert.equal(screen.queryByRole("link", { name: "Team Workspace" }), null);
  delete process.env.NEXT_PUBLIC_SA360_TEAM_WORKSPACE_ENABLED;
});
