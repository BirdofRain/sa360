import Link from "next/link";

import { ClientCutoverReadinessPanel } from "@/components/clients/client-cutover-readiness-panel";
import { Badge } from "@/components/ui/badge";
import {
  isGhlDestinationBlocker,
  isGhlDestinationWarning,
  legacyMasterRoutingApplicability,
  legacyRoutingApplicabilityLabel,
  overallStatusBadgeClass,
  overallStatusLabel,
} from "@/lib/clients/cutover-readiness-display";
import type { ClientCutoverReadinessReport } from "@/lib/clients/cutover-readiness-types";
import { cn } from "@/lib/utils";

/**
 * Legacy master-source delivery diagnostics, collapsed by default. The status
 * badge, routing-rule counts, allowlist warning, and canary steps live only in
 * this section. They open by default only when an active master-source routing
 * rule shows the legacy model applies to the client. Nothing here is part of
 * GHL destination setup, and nothing here approves or delivers anything.
 */
export function LegacyDeliveryDiagnostics({
  report,
  variant = "full",
}: {
  report: ClientCutoverReadinessReport;
  variant?: "full" | "summary";
}) {
  const applicability = legacyMasterRoutingApplicability(report);
  const applies = applicability === "legacy_master_source";
  const blockers = report.blockers.filter((blocker) => !isGhlDestinationBlocker(blocker)).length;
  const warnings = report.warnings.filter((warning) => !isGhlDestinationWarning(warning)).length;
  const clientHref = `/clients/${encodeURIComponent(report.clientAccountId)}`;

  return (
    <details
      className="rounded-xl border border-slate-200 bg-slate-50 dark:border-slate-800 dark:bg-slate-900"
      data-testid="legacy-delivery-diagnostics"
      open={applies}
    >
      <summary className="cursor-pointer px-4 py-3 text-sm text-slate-900 dark:text-slate-100">
        <span className="font-semibold">Legacy delivery diagnostics</span>
        {applies ? (
          <Badge variant="outline" className={cn("ml-2 w-fit", overallStatusBadgeClass(report.overallStatus))}>
            {overallStatusLabel(report.overallStatus)}
          </Badge>
        ) : null}
        <span className="mt-1 block text-xs font-normal text-slate-600 dark:text-slate-300">
          Only for legacy master-source routing, approve-delivery, and bulk live canary. Not part of GoHighLevel
          destination setup.
        </span>
      </summary>
      <div className="border-t border-slate-200 p-4 dark:border-slate-800">
        {variant === "full" ? (
          <ClientCutoverReadinessPanel report={report} quickLinks={false} />
        ) : (
          <div className="space-y-2 text-xs text-slate-700 dark:text-slate-200" data-testid="legacy-diagnostics-summary">
            <p>
              Routing-rule applicability: {legacyRoutingApplicabilityLabel(applicability)}.
              {report.legacyDelivery?.reason ? ` ${report.legacyDelivery.reason}` : ""}
            </p>
            <p>
              {blockers} legacy blocker(s), {warnings} legacy warning(s).
            </p>
            <Link href={`${clientHref}/delivery-config`} className="text-sky-700 hover:underline">
              View full legacy diagnostics →
            </Link>
          </div>
        )}
      </div>
    </details>
  );
}
