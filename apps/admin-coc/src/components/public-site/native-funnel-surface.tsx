import type { NativeFunnelContent, NativeFunnelTemplateKey } from "@sa360/shared";

/**
 * The rendered body of a native (LAL-hosted) funnel.
 *
 * One component serves both the operator preview frames and the public
 * `/f/{slug}` route, so a desktop or mobile preview cannot drift from what a
 * published page shows.
 *
 * Palette and type follow the documented Life Agent Launch values already used
 * by the Team Workspace pilot sheet (`life-agent-launch-pilot.module.css`):
 * Starlight #F8F7FF, White, Haze #E3E0FA, Night Sky #1B1F3B, Stratosphere
 * #34396C, Deep Blue #0058CC. Ignition red is intentionally absent.
 *
 * The CTA is a label only. It carries no destination and no form: the
 * scheduling link lives on lal_funnel_operator_settings_v1 (B01) and lead
 * delivery is off, so there is nothing for a visitor to submit here.
 */

export type NativeFunnelSurfaceProps = {
  content: NativeFunnelContent;
  templateKey: NativeFunnelTemplateKey;
  /** Shown to operators in a preview frame. Omitted on the public route. */
  watermark?: string;
};

export function NativeFunnelSurface({ content, templateKey, watermark }: NativeFunnelSurfaceProps) {
  return (
    <div
      data-testid="native-funnel-surface"
      className="flex min-h-full flex-col bg-[#f8f7ff] text-[#1b1f3b]"
    >
      {watermark ? (
        <p className="border-b border-[#e3e0fa] bg-[#1b1f3b] px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-white">
          {watermark}
        </p>
      ) : null}
      <main className="mx-auto w-full max-w-3xl px-5 py-10 sm:px-8 sm:py-14">
        <h1 className="text-balance text-3xl font-semibold leading-tight tracking-tight sm:text-4xl">
          {content.headline}
        </h1>
        {content.subheadline ? (
          <p className="mt-3 max-w-2xl text-base text-[#34396c] sm:text-lg">{content.subheadline}</p>
        ) : null}
        {content.bodyCopy.length > 0 ? (
          <div className="mt-6 space-y-4">
            {content.bodyCopy.map((paragraph, index) => (
              <p key={`${index}-${paragraph.slice(0, 16)}`} className="text-sm leading-6 text-[#34396c] sm:text-base">
                {paragraph}
              </p>
            ))}
          </div>
        ) : null}
        <div className="mt-8 rounded-xl border border-[#e3e0fa] bg-white p-5">
          <p
            data-testid="native-funnel-cta"
            className="inline-flex min-h-11 items-center justify-center rounded-lg border-2 border-[#1b1f3b] px-5 text-sm font-bold text-[#1b1f3b]"
          >
            {content.ctaLabel}
          </p>
          <p className="mt-3 text-xs text-[#34396c]">
            {templateKey === "lal_scheduling_offer"
              ? "This call to action waits on the funnel's scheduling link."
              : "This call to action has no destination yet."}{" "}
            Scheduling links are configured per funnel in funnel settings. No form is collected on
            this page.
          </p>
        </div>
      </main>
    </div>
  );
}
