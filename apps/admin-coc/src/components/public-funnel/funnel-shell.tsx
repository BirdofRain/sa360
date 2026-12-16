import type { ReactNode } from "react";
import type { FunnelStepView } from "@sa360/shared/public-funnel-view";

import { brandInitials, safeColor } from "./funnel-theme";
import { OutcomeCard } from "./outcome-card";
import { StepForm } from "./step-form";

export type FunnelShellProps = {
  view: FunnelStepView;
  /** URL segment used for form targets and legal links. */
  segment: string;
  notice?: string;
};

function BackForm({ view, segment }: { view: FunnelStepView; segment: string }): ReactNode {
  if (!view.canGoBack) return null;
  return (
    <form method="post" action={`/funnel/${segment}/back`} className="mt-4">
      <input type="hidden" name="stepKey" value={view.step?.key ?? ""} />
      <input type="hidden" name="revision" value={view.revision} />
      <button
        type="submit"
        className="min-h-11 rounded-md px-3 text-sm font-medium text-slate-600 underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--funnel-primary)]"
      >
        Back
      </button>
    </form>
  );
}

export function FunnelShell({ view, segment, notice }: FunnelShellProps): ReactNode {
  const primary = safeColor(view.brand.theme.primaryColor, "#1f4e79");
  const accent = safeColor(view.brand.theme.accentColor, "#b8641a");
  const percent = Math.min(100, Math.max(0, Math.round(view.progress.percent)));
  const bullets = view.presentation.offerBullets ?? [];

  return (
    <div
      className="min-h-dvh bg-slate-50 text-slate-900"
      style={{ "--funnel-primary": primary, "--funnel-accent": accent } as React.CSSProperties}
    >
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-3xl items-center gap-3 px-4 py-3">
          <span
            aria-hidden="true"
            className="flex h-9 w-9 items-center justify-center rounded-md text-sm font-semibold text-white"
            style={{ backgroundColor: primary }}
          >
            {brandInitials(view.brand.displayName)}
          </span>
          <span className="text-base font-semibold" style={{ color: primary }}>
            {view.brand.displayName}
          </span>
        </div>
      </header>

      <main className="mx-auto grid max-w-3xl gap-6 px-4 py-6 md:grid-cols-[1fr_1.1fr] md:gap-8 md:py-10">
        <section aria-labelledby="funnel-headline" className="md:pt-2">
          <h1 id="funnel-headline" className="text-2xl font-bold leading-tight md:text-3xl" style={{ color: primary }}>
            {view.presentation.headline}
          </h1>
          {view.presentation.subheadline ? (
            <p className="mt-3 text-base text-slate-700">{view.presentation.subheadline}</p>
          ) : null}
          {bullets.length > 0 ? (
            <ul className="mt-4 space-y-2 text-sm text-slate-700">
              {bullets.map((bullet) => (
                <li key={bullet} className="flex gap-2">
                  <span aria-hidden="true" className="mt-1 h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: accent }} />
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </section>

        <section
          aria-label="Your answers"
          className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm md:p-6"
        >
          {view.status === "active" ? (
            <div
              role="progressbar"
              aria-label="Progress"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={percent}
              className="mb-5 h-2 w-full overflow-hidden rounded-full bg-slate-100"
            >
              <div className="h-full rounded-full" style={{ width: `${percent}%`, backgroundColor: primary }} />
            </div>
          ) : null}

          {notice ? (
            <p role="status" className="mb-4 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
              {notice}
            </p>
          ) : null}

          {view.status === "active" && view.step ? (
            <StepForm view={view} step={view.step} segment={segment} />
          ) : (
            <OutcomeCard view={view} />
          )}

          <BackForm view={view} segment={segment} />
        </section>
      </main>

      <footer className="mx-auto max-w-3xl px-4 pb-10 text-xs text-slate-500">
        <p>
          {view.brand.legalEntityName} ·{" "}
          <a className="underline" href={view.brand.privacyPolicyUrl}>
            Privacy
          </a>{" "}
          ·{" "}
          <a className="underline" href={view.brand.termsUrl}>
            Terms
          </a>
        </p>
        <p className="mt-1">Synthetic proof of concept. No real quotes, leads, or offers.</p>
      </footer>
    </div>
  );
}
