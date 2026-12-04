import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import React from "react";

import type { ClientAccountListItem } from "@/lib/clients/types";

const deleted: string[] = [];
const refreshes: string[] = [];
const originalLoad = (module as NodeModule & { _load: typeof module._load })._load;
(module as NodeModule & { _load: typeof module._load })._load = function (
  request: string,
  parent: NodeModule,
  isMain: boolean
) {
  if (request === "next/navigation") {
    return {
      useRouter: () => ({
        push: () => undefined,
        refresh: () => {
          refreshes.push("refresh");
        },
        replace: () => undefined,
      }),
    };
  }
  if (request === "@/app/actions/clients") {
    return {
      deleteClientAction: async (clientAccountId: string) => {
        deleted.push(clientAccountId);
        return { ok: true };
      },
    };
  }
  return originalLoad.call(this, request, parent, isMain);
};

let ClientDirectory: typeof import("./client-directory.tsx").ClientDirectory;

function row(overrides: Partial<ClientAccountListItem>): ClientAccountListItem {
  return {
    clientAccountId: "client_1",
    clientDisplayName: "First Page Client",
    status: "active",
    portalEnabled: true,
    primaryNicheKeys: [],
    primaryProductTypes: [],
    hasGhlDestination: false,
    destinationSubaccountIdGhl: null,
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

const directory: ClientAccountListItem[] = [
  row({ clientAccountId: "client_1", clientDisplayName: "First Page Client", updatedAt: "2026-12-03T00:00:00.000Z" }),
  row({
    clientAccountId: "alex_rivera_search",
    clientDisplayName: "Alex Rivera",
    ghlLocationName: "Rivera East",
    destinationSubaccountIdGhl: "loc_rivera_east",
    hasGhlDestination: true,
    updatedAt: "2026-12-02T00:00:00.000Z",
  }),
  row({
    clientAccountId: "alex_rivera_west_search",
    clientDisplayName: "Alex Rivera",
    ghlLocationName: "Rivera West",
    destinationSubaccountIdGhl: "loc_rivera_west",
    hasGhlDestination: true,
    portalEnabled: false,
    updatedAt: "2026-12-01T00:00:00.000Z",
  }),
  row({
    clientAccountId: "diego_martinez_lozada",
    clientDisplayName: "Diego Martinez Lozada",
    status: "onboarding",
    portalEnabled: false,
    ghlLocationName: "Lozada Agency",
    destinationSubaccountIdGhl: "loc_lozada_77",
    hasGhlDestination: true,
    primaryProductTypes: ["aged"],
    updatedAt: "2020-01-01T00:00:00.000Z",
  }),
];

test.before(async () => {
  ({ ClientDirectory } = await import("./client-directory.tsx"));
});

test.afterEach(() => {
  cleanup();
  deleted.length = 0;
  refreshes.length = 0;
  window.location.href = "http://localhost:3000/clients";
});

test("search finds a later-page client and clear restores the first page", () => {
  window.location.href = "http://localhost:3000/clients";
  render(<ClientDirectory items={directory} loadError={null} initialQuery="" initialPage={1} pageSize={1} />);

  assert.equal(screen.getByText("First Page Client").textContent, "First Page Client");
  assert.equal(screen.queryByText("Diego Martinez Lozada"), null);
  assert.equal(screen.getByText("Page 1 of 4").textContent, "Page 1 of 4");

  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  assert.equal(screen.getByText("alex_rivera_search").textContent, "alex_rivera_search");
  assert.match(window.location.search, /page=2/);

  fireEvent.change(screen.getByLabelText("Search clients"), { target: { value: "  martinez " } });

  assert.equal(screen.getByText("Diego Martinez Lozada").textContent, "Diego Martinez Lozada");
  assert.equal(screen.getByText("diego_martinez_lozada").textContent, "diego_martinez_lozada");
  assert.equal(screen.getByText("Lozada Agency").textContent, "Lozada Agency");
  assert.equal(screen.getByRole("link", { name: "View" }).getAttribute("href"), "/clients/diego_martinez_lozada");
  assert.equal(screen.queryByText("Page 1 of 4"), null);
  assert.match(window.location.search, /q=martinez/);

  fireEvent.click(screen.getByRole("button", { name: "Clear" }));
  assert.equal(screen.getByText("First Page Client").textContent, "First Page Client");
  assert.equal(screen.queryByText("Diego Martinez Lozada"), null);
  assert.equal(window.location.search, "");
});

test("a restored directory URL is kept when the server payload has no query", () => {
  window.location.href = "http://localhost:3000/clients?q=martinez";
  const states: unknown[] = [];
  const original = window.history.replaceState.bind(window.history);
  window.history.replaceState = (data: unknown, unused: string, url?: string | URL | null) => {
    states.push(data);
    original(data, unused, url);
  };
  try {
    render(<ClientDirectory items={directory} loadError={null} initialQuery="" initialPage={1} pageSize={1} />);
    assert.equal((screen.getByLabelText("Search clients") as HTMLInputElement).value, "martinez");
    assert.equal(screen.getByText("Diego Martinez Lozada").textContent, "Diego Martinez Lozada");
    assert.match(window.location.search, /q=martinez/);
    assert.equal(states.includes(window.history.state), false);
  } finally {
    window.history.replaceState = original;
  }
});

test("duplicate names stay distinguishable and a GHL location id matches one of them", () => {
  render(<ClientDirectory items={directory} loadError={null} initialQuery="Alex Rivera" initialPage={1} />);

  const names = screen.getAllByText("Alex Rivera");
  assert.equal(names.length, 2);
  assert.equal(screen.getByText("alex_rivera_search").textContent, "alex_rivera_search");
  assert.equal(screen.getByText("alex_rivera_west_search").textContent, "alex_rivera_west_search");
  assert.equal(screen.getByText("Rivera West").textContent, "Rivera West");

  fireEvent.change(screen.getByLabelText("Search clients"), { target: { value: "loc_rivera_west" } });
  assert.equal(screen.getByText("alex_rivera_west_search").textContent, "alex_rivera_west_search");
  assert.equal(screen.queryByText("alex_rivera_search"), null);
  assert.equal(screen.getByText("Off").textContent, "Off");
});

test("a query with no match offers clear and a failed load does not report zero matches", () => {
  const { unmount } = render(
    <ClientDirectory items={directory} loadError={null} initialQuery="zzzz-no-such-client" initialPage={1} />
  );
  assert.match(screen.getByRole("status").textContent ?? "", /No clients match “zzzz-no-such-client”/);
  assert.equal(screen.queryByText("Diego Martinez Lozada"), null);
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  assert.equal(screen.getByText("First Page Client").textContent, "First Page Client");
  unmount();

  render(
    <ClientDirectory items={[]} loadError="Admin API request failed" initialQuery="Diego" initialPage={1} />
  );
  assert.match(screen.getByRole("alert").textContent ?? "", /Admin API request failed/);
  assert.equal(screen.queryByText(/No clients match/), null);
  assert.equal(screen.queryByText(/No client accounts yet/), null);
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  assert.deepEqual(refreshes, ["refresh"]);
});

test("Enter in the search field does not delete a client", () => {
  const confirms: string[] = [];
  const originalConfirm = window.confirm;
  window.confirm = (message?: string) => {
    confirms.push(message ?? "");
    return false;
  };
  try {
    render(<ClientDirectory items={directory} loadError={null} initialQuery="" initialPage={1} pageSize={1} />);
    const input = screen.getByLabelText("Search clients");
    fireEvent.change(input, { target: { value: "Diego" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.submit(input.closest("form") as HTMLFormElement);
    assert.equal(screen.getByRole("button", { name: "Delete" }).getAttribute("type"), "button");
    assert.deepEqual(deleted, []);
    assert.deepEqual(confirms, []);
    assert.equal(screen.getByText("Diego Martinez Lozada").textContent, "Diego Martinez Lozada");
  } finally {
    window.confirm = originalConfirm;
  }
});
