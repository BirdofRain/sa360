import assert from "node:assert/strict";
import test from "node:test";

import type { ClientAccountListItem } from "./types.ts";
import {
  CLIENT_SEARCH_FORBIDDEN,
  clientSearchModeFromAccess,
  loadStaffClientSearchIndex,
  searchStaffClientIndex,
  STAFF_CLIENT_SEARCH_HIT_KEYS,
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
    const result = await loadStaffClientSearchIndex(access, loader([item()], calls));
    assert.deepEqual(result, { ok: false, error: CLIENT_SEARCH_FORBIDDEN });
    assert.deepEqual(calls, []);
    assert.equal(clientSearchModeFromAccess(access), null);
  }
});

test("the finder index keeps only identification and navigation fields", async () => {
  const calls: string[] = [];
  const items = [
    item({
      portalLoginEmail: "secret@example.com",
      notes: "do-not-match-notes",
    } as Partial<ClientAccountListItem>),
    item({
      clientAccountId: "alex_rivera_search",
      clientDisplayName: "Alex Rivera",
      ghlLocationName: "Rivera East",
      destinationSubaccountIdGhl: "loc_rivera_east",
    }),
  ];
  const admin = await loadStaffClientSearchIndex({ kind: "admin" }, loader(items, calls));
  assert.equal(admin.ok, true);
  if (!admin.ok) return;
  assert.equal(admin.items.length, 2);
  assert.deepEqual(Object.keys(admin.items[0] ?? {}).sort(), [...STAFF_CLIENT_SEARCH_HIT_KEYS].sort());
  assert.equal(admin.items[0]?.href, "/clients/diego_martinez_lozada");
  assert.equal(JSON.stringify(admin).includes("secret@example.com"), false);
  assert.equal(JSON.stringify(admin).includes("do-not-match-notes"), false);
  assert.equal(JSON.stringify(admin).includes("portalEnabled"), false);
  assert.deepEqual(calls, ["load"]);

  const filtered = searchStaffClientIndex(admin.items, "  lozada agency ");
  assert.equal(filtered.ok, true);
  if (!filtered.ok) return;
  assert.equal(filtered.total, 1);
  assert.equal(filtered.items[0]?.clientAccountId, "diego_martinez_lozada");

  const workspace = await loadStaffClientSearchIndex(
    { kind: "staff_workspace", permissions: ["team_workspace"] },
    loader(items, calls)
  );
  assert.equal(workspace.ok, true);
  if (!workspace.ok) return;
  assert.equal(workspace.items[0]?.href, "/team-workspace/diego_martinez_lozada");
  assert.equal(workspace.items.some((hit) => hit.href.startsWith("/clients/")), false);
});

test("a failed directory read is an error, not an empty match list", async () => {
  const result = await loadStaffClientSearchIndex({ kind: "admin" }, async () => ({
    data: null,
    error: "Admin API request failed",
  }));
  assert.deepEqual(result, { ok: false, error: "Admin API request failed" });
});

test("an empty finder query does not use the index", () => {
  const result = searchStaffClientIndex(
    [
      {
        clientAccountId: "diego_martinez_lozada",
        clientDisplayName: "Diego Martinez Lozada",
        ghlLocationName: null,
        destinationSubaccountIdGhl: null,
        href: "/clients/diego_martinez_lozada",
      },
    ],
    "   "
  );
  assert.deepEqual(result, { ok: true, items: [], total: 0 });
});
