"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { startTransition } from "react";

import {
  isUnmodifiedPortalLeadListClick,
  portalLeadListHref,
} from "@/lib/client-portal/portal-lead-list-navigation";
import {
  PORTAL_LEAD_LIST_STATUS_OPTIONS,
  type PortalLeadListFilters,
  type PortalLeadListStatus,
} from "@/lib/client-portal/portal-lead-list-status";
import { portalSurfacePath } from "@/lib/client-portal/portal-surface";
import { cn } from "@/lib/utils";

export function PortalLeadsStatusFilter({
  active,
  filters,
  basePath,
}: {
  active: PortalLeadListStatus;
  filters?: PortalLeadListFilters;
  basePath?: string;
}) {
  const router = useRouter();

  return (
    <nav
      className="inline-flex max-w-full flex-wrap rounded-lg border border-slate-200 bg-white p-0.5 shadow-sm"
      aria-label="Lead status"
    >
      {PORTAL_LEAD_LIST_STATUS_OPTIONS.map((option) => {
        const isActive = option.value === active;
        const href = portalSurfacePath(basePath, portalLeadListHref(option.value, filters));
        return (
          <Link
            key={option.value}
            href={href}
            prefetch={false}
            scroll
            className={cn(
              "inline-flex min-h-9 shrink-0 items-center rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
              isActive
                ? "bg-slate-900 text-white"
                : "text-slate-600 hover:bg-slate-50 hover:text-slate-900"
            )}
            aria-current={isActive ? "page" : undefined}
            onClick={(event) => {
              if (!isUnmodifiedPortalLeadListClick(event)) return;
              event.preventDefault();
              startTransition(() => {
                router.push(href);
                router.refresh();
              });
            }}
          >
            {option.label}
          </Link>
        );
      })}
    </nav>
  );
}
