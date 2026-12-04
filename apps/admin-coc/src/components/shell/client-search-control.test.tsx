import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";

const nav = { pathname: "/orders" };
const pushes: string[] = [];
const searches: string[] = [];
type FinderIndex =
  | { ok: true; items: Array<Record<string, string | null>> }
  | { ok: false; error: string };
let searchResult: FinderIndex = { ok: true, items: [] };
let searchImpl: () => Promise<FinderIndex> = async () => {
  searches.push("load");
  return searchResult;
};

const originalLoad = (module as NodeModule & { _load: typeof module._load })._load;
(module as NodeModule & { _load: typeof module._load })._load = function (
  request: string,
  parent: NodeModule,
  isMain: boolean
) {
  if (request === "next/navigation") {
    return {
      usePathname: () => nav.pathname,
      useRouter: () => ({
        push: (href: string) => {
          pushes.push(href);
        },
        refresh: () => undefined,
        replace: () => undefined,
        prefetch: () => undefined,
      }),
    };
  }
  if (request === "@/app/actions/client-search") {
    return {
      loadStaffClientSearchIndexAction: () => searchImpl(),
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let DashboardHeader: typeof import("./dashboard-header.tsx").DashboardHeader;

test.before(async () => {
  ({ DashboardHeader } = await import("./dashboard-header.tsx"));
});

test.afterEach(() => {
  cleanup();
  nav.pathname = "/orders";
  pushes.length = 0;
  searches.length = 0;
  searchResult = { ok: true, items: [] };
  searchImpl = async () => {
    searches.push("load");
    return searchResult;
  };
  document.getElementById("client-directory-search")?.remove();
});

test("the header control is labeled Search clients and stays hidden when search cannot open a client", () => {
  const hidden = render(<DashboardHeader title="Webhook Monitor" clientSearch={null} />);
  assert.equal(screen.queryByRole("button", { name: "Search clients" }), null);
  assert.equal(screen.queryByText(/contacts, events/), null);
  hidden.unmount();

  render(<DashboardHeader title="Clients & Subaccounts" clientSearch="admin" />);
  assert.equal(screen.getByRole("button", { name: "Search clients" }).textContent?.includes("Search clients"), true);
  assert.equal(screen.queryByText(/contacts, events/), null);
});

test("on Clients & Subaccounts the header focuses the table search", () => {
  nav.pathname = "/clients";
  const input = document.createElement("input");
  input.id = "client-directory-search";
  document.body.appendChild(input);
  render(<DashboardHeader title="Clients & Subaccounts" clientSearch="admin" />);

  fireEvent.click(screen.getByRole("button", { name: "Search clients" }));
  assert.equal(document.activeElement, input);
  assert.equal(screen.queryByRole("dialog", { name: "Search clients" }), null);

  input.blur();
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  assert.equal(document.activeElement, input);

  input.blur();
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  assert.equal(document.activeElement, input);
  assert.deepEqual(searches, []);
});

test("elsewhere Ctrl+K opens one finder and Enter follows the authorized result", async () => {
  nav.pathname = "/orders";
  searchResult = {
    ok: true,
    items: [
      {
        clientAccountId: "diego_martinez_lozada",
        clientDisplayName: "Diego Martinez Lozada",
        ghlLocationName: "Lozada Agency",
        destinationSubaccountIdGhl: "loc_lozada_77",
        href: "/clients/diego_martinez_lozada",
      },
    ],
  };
  render(<DashboardHeader title="Orders" clientSearch="admin" />);
  const directory = document.createElement("input");
  directory.id = "client-directory-search";
  document.body.appendChild(directory);

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  assert.ok(screen.getByRole("dialog", { name: "Search clients" }));
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(searches, []);
  const field = document.getElementById("staff-client-finder");
  assert.ok(field instanceof HTMLInputElement);
  assert.notEqual(document.activeElement, directory);

  fireEvent.change(field, { target: { value: "martinez" } });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const result = await screen.findByRole("link", { name: /Diego Martinez Lozada/ });
  assert.equal(result.getAttribute("href"), "/clients/diego_martinez_lozada");
  assert.match(result.textContent ?? "", /diego_martinez_lozada/);
  assert.match(result.textContent ?? "", /Lozada Agency/);
  fireEvent.change(field, { target: { value: "lozada" } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(searches, ["load"]);

  fireEvent.keyDown(field, { key: "Enter" });
  assert.deepEqual(pushes, ["/clients/diego_martinez_lozada"]);
  assert.deepEqual(searches, ["load"]);
  assert.equal(document.querySelector("[role='dialog']"), null);
});

test("Escape closes the finder and returns focus to Search clients", () => {
  render(<DashboardHeader title="Orders" clientSearch="admin" />);
  const button = document.querySelector("button[aria-label='Search clients']");
  assert.ok(button instanceof HTMLButtonElement);
  fireEvent.click(button);
  const field = document.getElementById("staff-client-finder");
  assert.ok(field instanceof HTMLInputElement);
  fireEvent.keyDown(field, { key: "Escape" });
  assert.equal(document.querySelector("[role='dialog']"), null);
  assert.equal(document.activeElement, button);
});

test("a workspace finder uses the Team Workspace client route", async () => {
  nav.pathname = "/team-workspace";
  searchResult = {
    ok: true,
    items: [
      {
        clientAccountId: "diego_martinez_lozada",
        clientDisplayName: "Diego Martinez Lozada",
        ghlLocationName: null,
        destinationSubaccountIdGhl: null,
        href: "/team-workspace/diego_martinez_lozada",
      },
    ],
  };
  render(<DashboardHeader title="Team Workspace" clientSearch="workspace" />);
  fireEvent.click(screen.getByRole("button", { name: "Search clients" }));
  const field = document.getElementById("staff-client-finder");
  assert.ok(field instanceof HTMLInputElement);
  fireEvent.change(field, { target: { value: "diego" } });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const result = await screen.findByRole("link", { name: /Diego Martinez Lozada/ });
  assert.equal(result.getAttribute("href"), "/team-workspace/diego_martinez_lozada");
  assert.equal(result.getAttribute("href")?.startsWith("/clients/"), false);
});

test("an older finder response does not replace a newer query", async () => {
  let releaseOlder: (result: FinderIndex) => void = () => undefined;
  searchImpl = () => {
    searches.push("load");
    return new Promise((resolve) => {
      releaseOlder = resolve;
    });
  };
  render(<DashboardHeader title="Orders" clientSearch="admin" />);
  fireEvent.click(screen.getByRole("button", { name: "Search clients" }));
  const field = document.getElementById("staff-client-finder");
  assert.ok(field instanceof HTMLInputElement);
  fireEvent.change(field, { target: { value: "di" } });
  await new Promise((resolve) => setTimeout(resolve, 250));
  fireEvent.change(field, { target: { value: "diego" } });
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.deepEqual(searches, ["load"]);

  releaseOlder({
    ok: true,
    items: [
      {
        clientAccountId: "older_match",
        clientDisplayName: "Older Match",
        ghlLocationName: null,
        destinationSubaccountIdGhl: null,
        href: "/clients/older_match",
      },
      {
        clientAccountId: "diego_martinez_lozada",
        clientDisplayName: "Diego Martinez Lozada",
        ghlLocationName: null,
        destinationSubaccountIdGhl: null,
        href: "/clients/diego_martinez_lozada",
      },
    ],
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(screen.queryByText("Older Match"), null);
  assert.equal(screen.getByRole("link", { name: /Diego Martinez Lozada/ }).getAttribute("href"), "/clients/diego_martinez_lozada");
});

test("a finder failure is an error instead of no matches", async () => {
  searchResult = { ok: false, error: "Admin API request failed" };
  render(<DashboardHeader title="Orders" clientSearch="admin" />);
  fireEvent.click(screen.getByRole("button", { name: "Search clients" }));
  const field = document.getElementById("staff-client-finder");
  assert.ok(field instanceof HTMLInputElement);
  fireEvent.change(field, { target: { value: "diego" } });
  await new Promise((resolve) => setTimeout(resolve, 250));
  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /Admin API request failed/);
  assert.equal(screen.queryByText(/No clients match/), null);
});
