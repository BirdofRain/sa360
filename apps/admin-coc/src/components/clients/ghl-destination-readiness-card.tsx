import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import type { ClientCutoverDeliveryPaths } from "@/lib/clients/cutover-readiness-types";
import type { ClientDeliveryConfigSummary } from "@/lib/clients/delivery-config-types";
import { describeDestinationStatus, type DestinationConfigState } from "@/lib/clients/ghl-destination-status";
import { cn } from "@/lib/utils";

const STATE_CLASS: Record<DestinationConfigState, string> = {
  configured:
    "border-emerald-600/35 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950/45 dark:text-emerald-100",
  needs_attention:
    "border-amber-600/35 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100",
  not_configured:
    "border-amber-600/35 bg-amber-50 text-amber-950 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100",
};

/**
 * The only GHL destination readiness on Client Detail. It answers whether the
 * destination is configured and what needs attention, and reports authorization
 * to deliver live as a separate fact. It never enables or approves delivery.
 */
export function GhlDestinationReadinessCard({
  summary,
  deliveryPaths,
}: {
  summary: ClientDeliveryConfigSummary;
  deliveryPaths?: ClientCutoverDeliveryPaths | null;
}) {
  const status = describeDestinationStatus(summary, deliveryPaths);
  const onboardingHref = `/clients/${encodeURIComponent(summary.clientAccountId)}/onboarding`;
  const incomplete = status.checklist.filter((item) => !item.complete).length;

  return (
    <section
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_0_rgba(15,23,42,0.04)]"
      data-testid="ghl-destination-readiness"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-semibold text-slate-900">GoHighLevel destination</h2>
        <Badge variant="outline" className={cn("w-fit", STATE_CLASS[status.state])}>
          {status.label}
        </Badge>
      </div>

      {status.attention.length > 0 ? (
        <div className="mt-3" data-testid="ghl-destination-attention">
          <p className="text-xs font-medium text-slate-700">What needs attention</p>
          <ul className="mt-1 list-inside list-disc text-sm text-amber-900">
            {status.attention.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : status.state === "configured" ? (
        <p className="mt-2 text-sm text-slate-700">Nothing needs attention in the destination configuration.</p>
      ) : null}

      <p className="mt-2 text-sm text-slate-800" data-testid="ghl-destination-next-action">
        <span className="font-medium">Next action:</span> {status.nextAction}
        {status.action ? (
          <>
            {" "}
            <Link href={status.action.href} className="font-medium text-sky-700 underline">
              {status.action.label}
            </Link>
            .
          </>
        ) : null}
      </p>

      {status.checklist.length > 0 ? (
        <details className="mt-3 text-sm" open={incomplete > 0}>
          <summary className="cursor-pointer text-xs font-medium text-slate-700">
            Configuration checklist ({status.checklist.length - incomplete} of {status.checklist.length} complete)
          </summary>
          <ul className="mt-2 space-y-1">
            {status.checklist.map((item) => (
              <li key={item.key} className="flex items-start gap-2">
                <span className={item.complete ? "text-emerald-700" : "text-amber-800"} aria-hidden>
                  {item.complete ? "✓" : "○"}
                </span>
                <span>
                  {item.label}
                  {item.detail ? <span className="ml-1 text-xs text-muted-foreground">({item.detail})</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <dl className="mt-3 grid gap-2 border-t border-slate-100 pt-3 text-sm md:grid-cols-2">
        {status.deliveryPath ? (
          <div>
            <dt className="text-xs text-muted-foreground">Delivery path</dt>
            <dd data-testid="ghl-delivery-path">{status.deliveryPath}</dd>
          </div>
        ) : null}
        {status.liveAuthorization !== "unknown" ? (
          <div data-testid="ghl-live-authorization">
            <dt className="text-xs text-muted-foreground">Authorization to deliver live</dt>
            <dd>
              {status.liveAuthorization === "authorized" ? (
                "Authorized. Live delivery is on for this saved location."
              ) : (
                <>
                  Not authorized yet. This is separate from the configuration above and is a guarded step in{" "}
                  <Link href={onboardingHref} className="font-medium text-sky-700 underline">
                    client onboarding
                  </Link>
                  . Nothing on this page turns it on.
                </>
              )}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  );
}
