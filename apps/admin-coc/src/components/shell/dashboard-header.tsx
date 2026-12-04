"use client";

import { Bell } from "lucide-react";

import { ClientSearchControl } from "@/components/shell/client-search-control";
import type { ClientSearchMode } from "@/lib/clients/client-directory-search";
import { getPublicRegionLabel, getPublicSa360Env } from "@/lib/env";
import { cn } from "@/lib/utils";

/**
 * Top bar — layout/spacing from `docs/figma/generated-reference/.../TopBar.tsx`.
 * Env pills map `NEXT_PUBLIC_SA360_ENV`; optional `NEXT_PUBLIC_SA360_REGION` for region chip.
 */
export function DashboardHeader({
  title,
  subtitle,
  clientSearch = null,
}: {
  title: string;
  subtitle?: string;
  clientSearch?: ClientSearchMode | null;
}) {
  const env = getPublicSa360Env();
  const region = getPublicRegionLabel();

  const isProd = env === "production";
  const isStaging = env === "staging";

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white px-3 sm:gap-4 sm:px-6">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="truncate text-base font-semibold text-slate-900">{title}</h1>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]",
              isProd && "bg-emerald-50 text-emerald-700",
              isStaging && "bg-amber-50 text-amber-800",
              env === "development" && "bg-slate-100 text-slate-600"
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                isProd && "bg-emerald-500",
                isStaging && "bg-amber-500",
                env === "development" && "bg-slate-400"
              )}
            />
            {isProd ? "Production" : isStaging ? "Staging" : "Development"}
          </span>
          {region ? (
            <span className="rounded-full bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600">
              {region}
            </span>
          ) : null}
        </div>
        {subtitle ? <p className="mt-0.5 truncate text-xs text-slate-500">{subtitle}</p> : null}
      </div>
      <div className={cn("shrink-0 items-center gap-2 sm:gap-3", clientSearch ? "flex" : "hidden md:flex")}>
        {clientSearch ? <ClientSearchControl mode={clientSearch} /> : null}
        <button
          type="button"
          className="relative hidden rounded-md p-2 text-slate-500 hover:bg-slate-100 md:inline-flex"
          aria-label="Notifications (placeholder)"
        >
          <Bell className="size-4" aria-hidden />
          <span className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-red-500" aria-hidden />
        </button>
      </div>
    </header>
  );
}
