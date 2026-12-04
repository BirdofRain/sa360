import assert from "node:assert/strict";
import test from "node:test";

import {
  clientDirectoryHref,
  clientDirectorySearchUrl,
  clientMatchesDirectoryQuery,
  clientSearchModeForNavigation,
  filterClientDirectory,
  isClientDirectoryPath,
  paginateClientDirectory,
  parseClientDirectorySearchParams,
  type ClientDirectorySearchable,
} from "./client-directory-search.ts";

const diego: ClientDirectorySearchable = {
  clientAccountId: "diego_martinez_lozada",
  clientDisplayName: "Diego Martinez Lozada",
  ghlLocationName: "Lozada Agency",
  destinationSubaccountIdGhl: "loc_lozada_77",
};

const onboarding: ClientDirectorySearchable = {
  clientAccountId: "onboarding_search_client",
  clientDisplayName: "Onboarding Search Client",
  ghlLocationName: null,
  destinationSubaccountIdGhl: null,
};

const aged: ClientDirectorySearchable = {
  clientAccountId: "aged_only_buyer",
  clientDisplayName: "Aged Only Buyer",
  ghlLocationName: null,
  destinationSubaccountIdGhl: null,
};

test("name, slug, and stored GHL fields match the same client", () => {
  for (const query of ["Diego", "  martinez  ", "DIEGO_MARTINEZ_LOZADA", "lozada agency", "loc_lozada"]) {
    assert.equal(clientMatchesDirectoryQuery(diego, query), true, query);
  }
});

test("search ignores portal email and keeps onboarding and aged-only clients", () => {
  const withEmail = {
    ...onboarding,
    portalLoginEmail: "unique-secret@example.com",
    notes: "do-not-match-notes",
  };
  assert.equal(filterClientDirectory([withEmail], "unique-secret").length, 0);
  assert.equal(filterClientDirectory([withEmail], "do-not-match-notes").length, 0);

  const directory = [diego, onboarding, aged];
  assert.deepEqual(
    filterClientDirectory(directory, "").map((item) => item.clientAccountId),
    ["diego_martinez_lozada", "onboarding_search_client", "aged_only_buyer"]
  );
  assert.equal(filterClientDirectory(directory, "aged only")[0]?.clientAccountId, "aged_only_buyer");
  assert.equal(filterClientDirectory(directory, "onboarding search")[0]?.clientAccountId, "onboarding_search_client");
});

test("duplicate names stay in directory order and are distinguished by account id", () => {
  const east = {
    clientAccountId: "alex_rivera_search",
    clientDisplayName: "Alex Rivera",
    ghlLocationName: "Rivera East",
    destinationSubaccountIdGhl: "loc_rivera_east",
  };
  const west = {
    clientAccountId: "alex_rivera_west_search",
    clientDisplayName: "Alex Rivera",
    ghlLocationName: "Rivera West",
    destinationSubaccountIdGhl: "loc_rivera_west",
  };
  const matches = filterClientDirectory([east, west], "alex rivera");
  assert.deepEqual(
    matches.map((item) => item.clientAccountId),
    ["alex_rivera_search", "alex_rivera_west_search"]
  );
  assert.equal(filterClientDirectory([east, west], "loc_rivera_west")[0]?.clientAccountId, "alex_rivera_west_search");
});

test("a later page match is on page one after search, and an empty query restores order", () => {
  const items = Array.from({ length: 3 }, (_, index) => ({
    clientAccountId: `client_${index + 1}`,
    clientDisplayName: index === 2 ? "Later Page Client" : `First Page ${index + 1}`,
  }));
  const firstPage = paginateClientDirectory(items, 1, 1);
  assert.equal(firstPage.items[0]?.clientAccountId, "client_1");
  assert.equal(firstPage.pageCount, 3);

  const found = paginateClientDirectory(filterClientDirectory(items, "later page"), 1, 1);
  assert.equal(found.page, 1);
  assert.equal(found.items[0]?.clientAccountId, "client_3");

  const restored = paginateClientDirectory(filterClientDirectory(items, "   "), 1, 1);
  assert.equal(restored.items[0]?.clientAccountId, "client_1");
});

test("directory url keeps unrelated filters and resets page when the query changes", () => {
  assert.equal(parseClientDirectorySearchParams({ q: "  Diego ", page: "2" }).q, "Diego");
  assert.equal(parseClientDirectorySearchParams({ q: "Diego", page: "0" }).page, 1);
  assert.equal(parseClientDirectorySearchParams({ page: "nope" }).page, 1);

  const narrowed = clientDirectorySearchUrl("?status=onboarding&page=4&q=old", "Diego", 1);
  const params = new URLSearchParams(narrowed.split("?")[1]);
  assert.equal(params.get("status"), "onboarding");
  assert.equal(params.get("q"), "Diego");
  assert.equal(params.get("page"), null);
  assert.equal(clientDirectorySearchUrl("?status=active", "", 2), "/clients?status=active&page=2");
});

test("search destinations follow the staff shell and only the directory path focuses the table", () => {
  assert.equal(clientSearchModeForNavigation("admin"), "admin");
  assert.equal(clientSearchModeForNavigation("workspace"), "workspace");
  assert.equal(clientSearchModeForNavigation("observer"), null);
  assert.equal(clientSearchModeForNavigation("marketing"), null);
  assert.equal(clientDirectoryHref("admin", "diego_martinez_lozada"), "/clients/diego_martinez_lozada");
  assert.equal(
    clientDirectoryHref("workspace", "diego_martinez_lozada"),
    "/team-workspace/diego_martinez_lozada"
  );
  assert.equal(isClientDirectoryPath("/clients"), true);
  assert.equal(isClientDirectoryPath("/clients/diego_martinez_lozada"), false);
  assert.equal(isClientDirectoryPath("/team-workspace"), false);
});
