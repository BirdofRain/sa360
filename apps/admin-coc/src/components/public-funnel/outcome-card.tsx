import type { ReactNode } from "react";
import type { FunnelStepView } from "@sa360/shared/public-funnel-view";

export function OutcomeCard({ view }: { view: FunnelStepView }): ReactNode {
  const outcome = view.outcome;
  const completed = view.status === "completed";
  return (
    <div role="status" aria-live="polite" data-outcome={view.status}>
      <h2 className="text-xl font-semibold text-slate-900">
        {outcome?.headline ?? (completed ? "Thank you" : "We could not continue")}
      </h2>
      <p className="mt-2 text-base text-slate-700">
        {outcome?.body ??
          (completed ? "Your request was received." : "This option is not available for the information provided.")}
      </p>
    </div>
  );
}
