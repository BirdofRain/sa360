"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

import { ClientsList } from "@/components/clients/clients-list";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  clientDirectorySearchUrl,
  filterClientDirectory,
  paginateClientDirectory,
  CLIENT_DIRECTORY_PAGE_SIZE,
} from "@/lib/clients/client-directory-search";
import type { ClientAccountListItem } from "@/lib/clients/types";

export function ClientDirectory({
  items,
  loadError,
  initialQuery,
  initialPage,
  pageSize = CLIENT_DIRECTORY_PAGE_SIZE,
}: {
  items: ClientAccountListItem[];
  loadError: string | null;
  initialQuery: string;
  initialPage: number;
  pageSize?: number;
}) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [page, setPage] = useState(initialPage);
  // The server payload can be the unfiltered directory when Back restores a
  // history entry whose query was written on the client. Adopt the live URL
  // before writing it, or the first effect would erase the restored search.
  const [urlReady, setUrlReady] = useState(false);
  const trimmed = query.trim();
  const filtered = useMemo(() => filterClientDirectory(items, query), [items, query]);
  const paged = useMemo(() => paginateClientDirectory(filtered, page, pageSize), [filtered, page, pageSize]);

  useEffect(() => {
    function adoptLocation(force: boolean) {
      const params = new URLSearchParams(window.location.search);
      if (force || params.has("q")) setQuery(params.get("q") ?? "");
      if (force || params.has("page")) {
        const pageRaw = Number(params.get("page"));
        setPage(Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1);
      }
    }
    adoptLocation(false);
    setUrlReady(true);
    function onPopState() {
      adoptLocation(true);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    if (!urlReady) return;
    const next = clientDirectorySearchUrl(window.location.search, query, paged.page);
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === next) return;
    // Null state lets the App Router record this URL. Passing history.state
    // keeps Next's previous entry, and Back then opens the directory with no query.
    window.history.replaceState(null, "", next);
  }, [paged.page, query, urlReady]);

  function updateQuery(value: string) {
    setQuery(value);
    setPage(1);
  }

  const noMatches = !loadError && trimmed.length > 0 && filtered.length === 0;
  const directoryEmpty = !loadError && trimmed.length === 0 && items.length === 0;
  const statusMessage = loadError
    ? loadError
    : noMatches
      ? `No clients match “${trimmed}”.`
      : trimmed
        ? `${filtered.length} ${filtered.length === 1 ? "client matches" : "clients match"} “${trimmed}”.`
        : "Search by client name, account ID, or linked GHL subaccount.";

  return (
    <div className="space-y-3">
      <form
        role="search"
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <div className="grid min-w-0 flex-1 gap-1.5">
          <Label htmlFor="client-directory-search">Search clients</Label>
          <Input
            id="client-directory-search"
            name="q"
            type="search"
            value={query}
            onChange={(event) => updateQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
            placeholder="Name, account ID, or GHL subaccount"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            aria-describedby="client-directory-search-status"
          />
        </div>
        {trimmed ? (
          <Button type="button" variant="outline" onClick={() => updateQuery("")}>
            Clear
          </Button>
        ) : null}
      </form>

      <p
        id="client-directory-search-status"
        role={loadError ? "alert" : "status"}
        className={trimmed || loadError ? "text-sm text-slate-600" : "sr-only"}
      >
        {statusMessage}
      </p>

      {noMatches ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/50 px-4 py-8 text-center">
          <Button type="button" variant="outline" onClick={() => updateQuery("")}>
            Clear search
          </Button>
        </div>
      ) : null}

      {loadError ? (
        <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/50 px-4 py-8 text-center">
          <Button type="button" variant="outline" onClick={() => router.refresh()}>
            Try again
          </Button>
        </div>
      ) : null}

      {directoryEmpty ? (
        <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50/50 px-4 py-10 text-center text-sm text-muted-foreground">
          No client accounts yet. Create one to start onboarding.
        </p>
      ) : null}

      {!loadError && paged.items.length > 0 ? <ClientsList items={paged.items} /> : null}

      {!loadError && paged.pageCount > 1 ? (
        <nav aria-label="Client pages" className="flex flex-wrap items-center justify-between gap-2">
          <Button type="button" variant="outline" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>
            Previous
          </Button>
          <p className="text-sm text-slate-600">
            Page {paged.page} of {paged.pageCount}
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={paged.page >= paged.pageCount}
            onClick={() => setPage(paged.page + 1)}
          >
            Next
          </Button>
        </nav>
      ) : null}
    </div>
  );
}
