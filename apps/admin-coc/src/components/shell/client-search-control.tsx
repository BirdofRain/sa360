"use client";

import { Command, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { loadStaffClientSearchIndexAction } from "@/app/actions/client-search";
import {
  CLIENT_FINDER_DEBOUNCE_MS,
  isClientDirectoryPath,
  type ClientSearchMode,
} from "@/lib/clients/client-directory-search";
import {
  searchStaffClientIndex,
  type StaffClientSearchHit,
  type StaffClientSearchIndexResponse,
  type StaffClientSearchResponse,
} from "@/lib/clients/staff-client-search";

export function ClientSearchControl({ mode }: { mode: ClientSearchMode }) {
  const pathname = usePathname();
  const router = useRouter();
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const openSearchRef = useRef<() => void>(() => undefined);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const queryRef = useRef("");
  const indexRef = useRef<StaffClientSearchHit[] | null>(null);
  const loadRef = useRef<Promise<StaffClientSearchIndexResponse> | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<StaffClientSearchResponse | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [mac, setMac] = useState(false);

  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform) || /Mac/.test(navigator.userAgent));
  }, []);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.altKey || event.shiftKey || !(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      openSearchRef.current();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!open) return;
    const input = document.getElementById("staff-client-finder");
    if (input instanceof HTMLInputElement) input.focus();
  }, [open]);

  queryRef.current = query;

  function ensureIndex(): Promise<StaffClientSearchIndexResponse> {
    if (indexRef.current) return Promise.resolve({ ok: true, items: indexRef.current });
    if (!loadRef.current) {
      loadRef.current = loadStaffClientSearchIndexAction().then((response) => {
        if (response.ok) indexRef.current = response.items;
        else loadRef.current = null;
        return response;
      });
    }
    return loadRef.current;
  }

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setPending(false);
      setResult(null);
      return;
    }
    if (indexRef.current) {
      setResult(searchStaffClientIndex(indexRef.current, trimmed));
      setPending(false);
      setActiveIndex(0);
      return;
    }
    let cancelled = false;
    setPending(true);
    const timer = window.setTimeout(() => {
      void ensureIndex().then((response) => {
        if (cancelled) return;
        const current = queryRef.current.trim();
        if (!current) {
          setPending(false);
          setResult(null);
          return;
        }
        if (!response.ok) {
          setResult(response);
          setPending(false);
          return;
        }
        setResult(searchStaffClientIndex(response.items, current));
        setPending(false);
        setActiveIndex(0);
      });
    }, CLIENT_FINDER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: MouseEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointer);
    return () => document.removeEventListener("mousedown", onPointer);
  }, [open]);

  function focusDirectorySearch(): boolean {
    if (mode !== "admin" || !isClientDirectoryPath(pathname)) return false;
    const input = document.getElementById("client-directory-search");
    if (!(input instanceof HTMLInputElement)) return false;
    setOpen(false);
    input.focus();
    input.scrollIntoView({ block: "center" });
    return true;
  }

  function openSearch() {
    if (focusDirectorySearch()) return;
    setOpen(true);
  }
  openSearchRef.current = openSearch;

  function openHit(hit: StaffClientSearchHit | undefined) {
    if (!hit) return;
    setOpen(false);
    router.push(hit.href);
  }

  const hits = result?.ok ? result.items : [];
  const trimmed = query.trim();

  return (
    <div ref={rootRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        className="flex max-w-[46vw] items-center gap-2 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100 sm:max-w-md"
        aria-label="Search clients"
        aria-keyshortcuts="Control+K Meta+K"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={openSearch}
      >
        <Search className="size-3.5 shrink-0 opacity-70" aria-hidden />
        <span className="truncate">Search clients</span>
        <span className="ml-1 hidden shrink-0 items-center gap-1 rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 ring-1 ring-slate-200 sm:inline-flex">
          {mac ? (
            <>
              <Command className="size-3" aria-hidden />K
            </>
          ) : (
            "Ctrl+K"
          )}
        </span>
      </button>
      {open ? (
        <div
          id={panelId}
          role="dialog"
          aria-label="Search clients"
          className="fixed inset-x-3 top-16 z-30 rounded-md border border-slate-200 bg-white p-3 shadow-lg sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-96"
        >
          <form
            role="search"
            onSubmit={(event) => {
              event.preventDefault();
            }}
          >
            <label className="sr-only" htmlFor="staff-client-finder">
              Search clients
            </label>
            <input
              id="staff-client-finder"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  setOpen(false);
                  buttonRef.current?.focus();
                  return;
                }
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActiveIndex((index) => Math.min(index + 1, Math.max(hits.length - 1, 0)));
                  return;
                }
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActiveIndex((index) => Math.max(index - 1, 0));
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  openHit(hits[activeIndex]);
                }
              }}
              placeholder="Name, account ID, or GHL subaccount"
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              className="h-10 w-full rounded-md border border-slate-200 px-3 text-sm text-slate-900"
            />
          </form>
          <div className="mt-2" aria-live="polite">
            {!trimmed ? <p className="px-1 py-2 text-sm text-slate-500">Type a client name or account ID.</p> : null}
            {trimmed && pending && !result ? <p className="px-1 py-2 text-sm text-slate-500">Searching…</p> : null}
            {trimmed && result && !result.ok ? (
              <p role="alert" className="px-1 py-2 text-sm text-red-700">
                {result.error}
              </p>
            ) : null}
            {trimmed && result?.ok && hits.length === 0 && !pending ? (
              <p className="px-1 py-2 text-sm text-slate-600">No clients match “{trimmed}”.</p>
            ) : null}
            {hits.length > 0 ? (
              <ul className="max-h-80 overflow-auto">
                {hits.map((hit, index) => (
                  <li key={hit.clientAccountId}>
                    <Link
                      href={hit.href}
                      className={
                        index === activeIndex
                          ? "block rounded-md bg-slate-900 px-3 py-2 text-sm text-white"
                          : "block rounded-md px-3 py-2 text-sm text-slate-800 hover:bg-slate-100"
                      }
                      onClick={() => setOpen(false)}
                    >
                      <span className="block font-medium">{hit.clientDisplayName}</span>
                      <span className={index === activeIndex ? "text-xs text-slate-200" : "text-xs text-slate-500"}>
                        {hit.clientAccountId}
                        {hit.ghlLocationName || hit.destinationSubaccountIdGhl
                          ? ` · ${hit.ghlLocationName ?? hit.destinationSubaccountIdGhl}`
                          : ""}
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : null}
            {result?.ok && result.total > hits.length ? (
              <p className="px-1 pt-2 text-xs text-slate-500">Keep typing to narrow the list.</p>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
