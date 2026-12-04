import assert from "node:assert/strict";
import test from "node:test";

import type { ClientAccountListItem } from "./types.ts";
import {
  CLIENT_SEARCH_FORBIDDEN,
  clientSearchModeFromAccess,
  runStaffClientSearch,
  type StaffClientDirectoryLoad,
  type StaffClientSearchAccess,
} from "./staff-client-search.ts";

function item(overrides: Partial<ClientAccountListItem> = {}): ClientAccountListItem {
  return {
    clientAccountId: "diego_martinez_lozada",
    clientDisplayName: "Diego Martinez Lozada",
    status: "active",
    portalEnabled: false,
    primaryNicheKeys: [],
    primaryProductTypes: ["aged"],
    hasGhlDestination: true,
    destinationSubaccountIdGhl: "loc_lozada_77",
    ghlLocationName: "Lozada Agency",
    updatedAt: "2020-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function loader(items: ClientAccountListItem[], calls: string[]): () => Promise<StaffClientDirectoryLoad> {
  return async () => {
    calls.push("load");
    return { data: { items }, error: null };
  };
}

test("signed-out, customer, observer, and limited sessions cannot read the directory", async () => {
  const denied: StaffClientSearchAccess[] = [
    { kind: "anonymous" },
    { kind: "observer" },
    { kind: "staff_limited" },
    { kind: "staff_workspace", permissions: ["team_operations"] },
  ];
  for (const access of denied) {
    const calls: string[] = [];
    const result = await runStaffClientSearch(access, "Diego", loader([item()], calls));
    assert.deepEqual(result, { ok: false, error: CLIENT_SEARCH_FORBIDDEN });
    assert.deepEqual(calls, []);
    assert.equal(clientSearchModeFromAccess(access), null);
  }
});

test("admin and team workspace searches open the destination that role already has", async () => {
  const calls: string[] = [];
  const items = [
    item(),
    item({
      clientAccountId: "alex_rivera_search",
      clientDisplayName: "Alex Rivera",
      ghlLocationName: "Rivera East",
      destinationSubaccountIdGhl: "loc_rivera_east",
      portalLoginEmail: "secret@example.com",
    } as Partial<ClientAccountListItem>),
  ];
  const admin = await runStaffClientSearch({ kind: "admin" }, "  lozada agency ", loader(items, calls));
  assert.equal(admin.ok, true);
  if (!admin.ok) return;
  assert.equal(admin.total, 1);
  assert.equal(admin.items[0]?.href, "/clients/diego_martinez_lozada");
  assert.equal(JSON.stringify(admin).includes("secret@example.com"), false);
  assert.deepEqual(calls, ["load"]);

  const workspace = await runStaffClientSearch(
    { kind: "staff_workspace", permissions: ["team_workspace"] },
    "diego_martinez_lozada",
    loader(items, calls)
  );
  assert.equal(workspace.ok, true);
  if (!workspace.ok) return;
  assert.equal(workspace.items[0]?.href, "/team-workspace/diego_martinez_lozada");
  assert.equal(workspace.items.some((hit) => hit.href.startsWith("/clients/")), false);
});

test("a failed directory read is an error, not an empty match list", async () => {
  const result = await runStaffClientSearch({ kind: "admin" }, "Diego", async () => ({
    data: null,
    error: "Admin API request failed",
  }));
  assert.deepEqual(result, { ok: false, error: "Admin API request failed" });
});

test("an empty finder query does not load the directory", async () => {
  const calls: string[] = [];
  const result = await runStaffClientSearch({ kind: "admin" }, "   ", loader([item()], calls));
  assert.deepEqual(result, { ok: true, items: [], total: 0 });
  assert.deepEqual(calls, []);
});
