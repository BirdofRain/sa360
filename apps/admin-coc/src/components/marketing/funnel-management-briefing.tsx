"use client";

import { planFunnelDuplication, type FunnelDuplicationPlan } from "@sa360/shared";
import { useState, type ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const SAMPLE = {
  sourceFunnelId: "sample-source-funnel",
  hosting: "leadcapture_hosted" as const,
  templateRef: "leadcapture:quiz",
  contentRef: "landing_content_v1:aged-vet-leads",
  scheduling: {
    schedulingUrl: "https://calendar.example/book",
    ctaEnabled: true,
    ctaLabel: "Schedule a call",
  },
  presentation: {
    headline: "Veteran mortgage protection",
    subheadline: "A short plain-text line for the draft preview.",
    ctaLabel: "Get a quote",
  },
  publicRoute: "https://go.example.com/learn-original",
  providerFunnelId: "00000000-0000-4000-8000-000000000001",
  requestedPublicRoute: "https://go.example.com/learn-copy",
  existingPublicRoutes: ["go.example.com/learn-original"],
};

const CAPABILITIES = [
  ["List", "Available when the catalog flag is exactly true"],
  ["Duplicate", "Held. The planner copies a draft and does not publish it"],
  ["Edit landing text", "Held for LeadCapture. Aged Vet copy stays in its own editor"],
  ["Scheduling URL", "Delegated to the operator-settings contract"],
  ["Desktop and mobile preview", "Draft plain text only"],
  ["Publish and archive", "Held"],
  ["Performance", "Attribution identity only. Counts are not copied"],
] as const;

export function FunnelManagementBriefing() {
  const [plan, setPlan] = useState<FunnelDuplicationPlan | null>(null);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <Badge variant="secondary">HOLD</Badge>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Recommended architecture is hybrid. SA360 can brief and plan a duplicate. It does not
          create a LeadCapture funnel, allocate a provider id, or turn on lead delivery. The live
          catalog stays off until SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED is exactly true.
        </p>
      </div>

      <div className="overflow-hidden rounded-xl border border-border bg-card">
        <div className="hidden border-b border-border px-4 py-2 text-sm font-medium sm:grid sm:grid-cols-[220px_1fr] sm:gap-3">
          <span>Operator action</span>
          <span>This version</span>
        </div>
        <ul>
          {CAPABILITIES.map(([action, state]) => (
            <li
              key={action}
              className="grid gap-1 border-b border-border px-4 py-3 text-sm last:border-b-0 sm:grid-cols-[220px_1fr] sm:gap-3"
            >
              <span className="font-medium">{action}</span>
              <span className="text-muted-foreground">{state}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-3">
        <Button
          type="button"
          variant="outline"
          onClick={() => setPlan(planFunnelDuplication(SAMPLE))}
        >
          Plan a sample duplicate
        </Button>
        <p className="text-xs text-muted-foreground">
          The sample uses example.com. It is not a live funnel and it does not read the database.
        </p>
      </div>

      {plan ? <DraftPreview plan={plan} /> : null}
    </div>
  );
}

function DraftPreview({ plan }: { plan: FunnelDuplicationPlan }) {
  const headline = plan.copied.presentation.headline ?? "No headline copied";
  const subheadline = plan.copied.presentation.subheadline ?? "";
  const cta = plan.copied.presentation.ctaLabel ?? "Continue";
  return (
    <div className="space-y-3">
      <p className="text-sm">
        Draft route {plan.publicRoute ?? "not allocated"}. Public access is off. Provider id is
        not copied. The plan cannot be executed.
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        <PreviewFrame id="funnel-preview-desktop" label="Desktop draft preview" width="max-w-full">
          <PreviewCopy headline={headline} subheadline={subheadline} cta={cta} />
        </PreviewFrame>
        <PreviewFrame id="funnel-preview-mobile" label="Mobile draft preview" width="max-w-[390px]">
          <PreviewCopy headline={headline} subheadline={subheadline} cta={cta} />
        </PreviewFrame>
      </div>
    </div>
  );
}

function PreviewFrame({
  id,
  label,
  width,
  children,
}: {
  id: string;
  label: string;
  width: string;
  children: ReactNode;
}) {
  return (
    <section data-testid={id} className={`space-y-2 ${width}`}>
      <h2 className="text-sm font-medium">{label}</h2>
      <div className="rounded-xl border border-border bg-card p-4">{children}</div>
    </section>
  );
}

function PreviewCopy({
  headline,
  subheadline,
  cta,
}: {
  headline: string;
  subheadline: string;
  cta: string;
}) {
  return (
    <div className="space-y-3">
      <h3 className="text-xl font-semibold tracking-tight">{headline}</h3>
      {subheadline ? <p className="text-sm text-muted-foreground">{subheadline}</p> : null}
      <span className="inline-flex rounded-md border border-border px-3 py-2 text-sm">{cta}</span>
    </div>
  );
}
