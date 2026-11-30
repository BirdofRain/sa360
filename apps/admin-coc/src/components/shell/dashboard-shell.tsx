"use client";

import type { ReactNode } from "react";

import { AdminCocAccessProvider } from "@/components/auth/admin-coc-access";
import { AdminSessionFooter } from "@/components/auth/admin-session-footer";
import { SupportTicketLauncher } from "@/components/support/SupportTicketLauncher";
import { DashboardHeader } from "@/components/shell/dashboard-header";
import { SidebarNav } from "@/components/shell/sidebar-nav";
import {
  ADMIN_COC_ROLE_OBSERVER,
  type AdminCocRole,
} from "@/lib/admin-coc-observer-access";

type DashboardShellProps = {
  children: ReactNode;
  title: string;
  description?: string;
  adminGateEnabled: boolean;
  sessionRole: AdminCocRole | null;
  navigation?: "admin" | "observer" | "workspace" | "marketing" | "workspace_marketing";
};

/**
 * App chrome — sidebar + header aligned with Figma reference layout
 * (`docs/figma/generated-reference/internal-admin-dashboard`).
 */
export function DashboardShell({
  children,
  title,
  description,
  adminGateEnabled,
  sessionRole,
  navigation = "admin",
}: DashboardShellProps) {
  const readOnly = navigation === "observer" || sessionRole === ADMIN_COC_ROLE_OBSERVER;
  const marketingOnly = navigation === "marketing";
  const workspaceMarketing = navigation === "workspace_marketing";
  const workspaceOnly = navigation === "workspace";
  const sidebarNavigation = marketingOnly
    ? "marketing"
    : workspaceMarketing
      ? "workspace_marketing"
      : workspaceOnly
        ? "workspace"
        : "operator";
  const workspaceLabel = marketingOnly
    ? "SA360 · Marketing"
    : workspaceMarketing
      ? "SA360 · Team and Marketing"
      : workspaceOnly
        ? "SA360 · Team Workspace"
        : readOnly
          ? "SA360 · Read-only Observer"
          : "SA360 · Internal Admin";
  return (
    <AdminCocAccessProvider role={sessionRole}>
    <div className="flex h-screen min-h-screen w-full flex-col bg-slate-50 text-slate-900 md:flex-row">
      <aside
        className="sticky top-0 hidden h-screen w-[248px] shrink-0 flex-col border-r border-slate-200 bg-white md:flex"
        aria-label="Application"
      >
        <div className="flex items-center gap-2 px-4 py-4">
          <div className="grid size-8 place-items-center rounded-lg bg-slate-900 text-sm font-semibold text-white">
            S
          </div>
          <div>
            <div className="text-sm font-semibold leading-tight text-slate-900">Smart Agent 360</div>
            <div className="text-[11px] leading-tight text-slate-500">Central Operating Center</div>
          </div>
        </div>
        <div className="px-3 pb-2">
          <div className="rounded-md bg-slate-50 px-2.5 py-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">Workspace</div>
            <div className="text-xs font-medium text-slate-800">{workspaceLabel}</div>
          </div>
        </div>
        <SidebarNav navigation={sidebarNavigation} />
        <div className="mt-auto space-y-3 border-t border-slate-100 px-3 py-3">
          <AdminSessionFooter gateEnabled={adminGateEnabled} readOnly={readOnly} />
          <p className="text-[11px] leading-snug text-slate-500">
            Beta UI — connect admin API when ready. Visual reference:{" "}
            <span className="font-mono text-[10px] text-slate-400">docs/figma/generated-reference</span>
          </p>
        </div>
      </aside>
      <details className="shrink-0 border-b border-slate-200 bg-white md:hidden">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-900">
          Smart Agent 360 menu
        </summary>
        <div className="max-h-[70vh] overflow-auto border-t border-slate-100 pb-3">
          <SidebarNav navigation={sidebarNavigation} />
        </div>
      </details>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <DashboardHeader title={title} subtitle={description} />
        <main className="flex-1 overflow-auto p-3 sm:p-6">{children}</main>
      </div>
      {readOnly || workspaceOnly || marketingOnly || workspaceMarketing ? null : <SupportTicketLauncher />}
    </div>
    </AdminCocAccessProvider>
  );
}
