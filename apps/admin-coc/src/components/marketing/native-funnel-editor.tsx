"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";

import {
  NATIVE_FUNNEL_LIMIT,
  NATIVE_FUNNEL_TEMPLATES,
  nativeFunnelContentEquals,
  type NativeFunnelContent,
  type NativeFunnelView,
} from "@sa360/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeFunnelSurface } from "@/components/public-site/native-funnel-surface";
import type { NativeFunnelResult } from "@/lib/native-funnels/api";

/**
 * Operator editor for one native funnel draft.
 *
 * Every write sends the revision the editor last read. A 409 does not discard
 * the operator's text: the banner offers a reload, and the stored draft is only
 * replaced when the operator asks for it.
 */

export type NativeFunnelEditorProps = {
  initial: NativeFunnelView;
  saveDraft: (
    sourceFunnelId: string,
    input: { expectedRevision: number; content: NativeFunnelContent; note?: string | null }
  ) => Promise<NativeFunnelResult>;
  publish: (
    sourceFunnelId: string,
    input: { expectedRevision: number; note?: string | null }
  ) => Promise<NativeFunnelResult>;
  rename: (
    sourceFunnelId: string,
    input: { expectedRevision: number; name: string }
  ) => Promise<NativeFunnelResult>;
  restore: (
    sourceFunnelId: string,
    input: { expectedRevision: number; revisionNumber: number; note?: string | null }
  ) => Promise<NativeFunnelResult>;
  archive: (
    sourceFunnelId: string,
    input: { expectedRevision: number }
  ) => Promise<NativeFunnelResult>;
  reload: (sourceFunnelId: string) => Promise<NativeFunnelResult>;
};

type Status =
  | { kind: "idle" }
  | { kind: "busy" }
  | { kind: "saved"; message: string }
  | { kind: "error"; message: string; conflict: boolean; issues?: { path: string; message: string }[] };

function bodyToText(bodyCopy: string[]): string {
  return bodyCopy.join("\n\n");
}

function textToBody(value: string): string[] {
  return value
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, " ").trim())
    .filter((paragraph) => paragraph.length > 0);
}

export function NativeFunnelEditor(props: NativeFunnelEditorProps) {
  const [funnel, setFunnel] = useState(props.initial);
  const [name, setName] = useState(props.initial.name);
  const [headline, setHeadline] = useState(props.initial.draft.headline);
  const [subheadline, setSubheadline] = useState(props.initial.draft.subheadline);
  const [bodyText, setBodyText] = useState(bodyToText(props.initial.draft.bodyCopy));
  const [ctaLabel, setCtaLabel] = useState(props.initial.draft.ctaLabel);
  const [note, setNote] = useState("");
  const [status, setStatus] = useState<Status>({ kind: "idle" });

  const draft: NativeFunnelContent = {
    headline: headline.replace(/\s+/g, " ").trim(),
    subheadline: subheadline.replace(/\s+/g, " ").trim(),
    bodyCopy: textToBody(bodyText),
    ctaLabel: ctaLabel.replace(/\s+/g, " ").trim(),
  };
  const dirty = !nativeFunnelContentEquals(draft, funnel.draft) || name.trim() !== funnel.name;
  const archived = funnel.lifecycle === "archived";

  function adopt(next: NativeFunnelView, message: string) {
    setFunnel(next);
    setName(next.name);
    setHeadline(next.draft.headline);
    setSubheadline(next.draft.subheadline);
    setBodyText(bodyToText(next.draft.bodyCopy));
    setCtaLabel(next.draft.ctaLabel);
    setNote("");
    setStatus({ kind: "saved", message });
  }

  function fail(result: Exclude<NativeFunnelResult, { ok: true }>) {
    setStatus({
      kind: "error",
      message: result.message,
      conflict: result.code === "revision_mismatch",
      issues: result.issues,
    });
  }

  async function run(
    action: () => Promise<NativeFunnelResult>,
    successMessage: string,
    options: { keepEdits?: boolean } = {}
  ) {
    setStatus({ kind: "busy" });
    const result = await action();
    if (!result.ok) {
      fail(result);
      return;
    }
    if (options.keepEdits) {
      setFunnel(result.funnel);
      setStatus({ kind: "saved", message: successMessage });
      return;
    }
    adopt(result.funnel, successMessage);
  }

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={archived ? "outline" : funnel.lifecycle === "published" ? "default" : "secondary"}>
            {funnel.lifecycle}
          </Badge>
          <span data-testid="native-funnel-route" className="font-mono text-sm">
            {funnel.publicRoute}
          </span>
          <span className="text-xs text-muted-foreground">revision {funnel.revision}</span>
        </div>
        <p className="max-w-3xl text-sm text-muted-foreground">
          Lead delivery is off for this funnel and nothing on this page turns it on. Public
          rendering needs SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED to be exactly true, which is
          a separate switch from the operator drafts flag.
        </p>
        <Link href="/marketing/native-funnels" className="text-sm underline underline-offset-4">
          Back to native funnels
        </Link>
      </header>

      {status.kind === "error" ? (
        <div data-testid="native-funnel-error" role="alert" className="space-y-2 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm">
          <p>{status.message}</p>
          {status.issues?.length ? (
            <ul className="list-disc space-y-1 pl-5 text-xs">
              {status.issues.map((issue) => (
                <li key={`${issue.path}-${issue.message}`}>
                  {issue.path ? `${issue.path}: ` : ""}
                  {issue.message}
                </li>
              ))}
            </ul>
          ) : null}
          {status.conflict ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void run(() => props.reload(funnel.sourceFunnelId), "Reloaded the stored draft.")}
            >
              Reload the stored draft
            </Button>
          ) : null}
        </div>
      ) : null}

      {status.kind === "saved" ? (
        <p data-testid="native-funnel-status" className="rounded-xl border border-border bg-card p-3 text-sm">
          {status.message}
        </p>
      ) : null}

      {archived ? (
        <p data-testid="native-funnel-archived" className="rounded-xl border border-border bg-card p-4 text-sm">
          This funnel is archived. It is not publicly reachable and its copy cannot be edited.
        </p>
      ) : null}

      <section className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Field label="Funnel name" hint={`Operator-facing. Renaming never changes ${funnel.publicRoute}.`}>
            <Input
              value={name}
              maxLength={NATIVE_FUNNEL_LIMIT.name}
              disabled={archived}
              onChange={(event) => setName(event.target.value)}
              aria-label="Funnel name"
            />
          </Field>
          <Field label="Headline">
            <Input
              value={headline}
              maxLength={NATIVE_FUNNEL_LIMIT.headline}
              disabled={archived}
              onChange={(event) => setHeadline(event.target.value)}
              aria-label="Headline"
            />
          </Field>
          <Field label="Subheadline" hint="Optional.">
            <Textarea
              value={subheadline}
              rows={2}
              maxLength={NATIVE_FUNNEL_LIMIT.subheadline}
              disabled={archived}
              onChange={(event) => setSubheadline(event.target.value)}
              aria-label="Subheadline"
            />
          </Field>
          <Field label="Body copy" hint="One paragraph per blank line.">
            <Textarea
              value={bodyText}
              rows={6}
              disabled={archived}
              onChange={(event) => setBodyText(event.target.value)}
              aria-label="Body copy"
            />
          </Field>
          <Field label="CTA label" hint="Label only. The destination is the funnel's scheduling link.">
            <Input
              value={ctaLabel}
              maxLength={NATIVE_FUNNEL_LIMIT.ctaLabel}
              disabled={archived}
              onChange={(event) => setCtaLabel(event.target.value)}
              aria-label="CTA label"
            />
          </Field>
          <Field label="Note" hint="Recorded on the revision and the audit row.">
            <Input
              value={note}
              maxLength={NATIVE_FUNNEL_LIMIT.note}
              disabled={archived}
              onChange={(event) => setNote(event.target.value)}
              aria-label="Note"
            />
          </Field>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={archived || status.kind === "busy" || !dirty}
              onClick={() =>
                void run(async () => {
                  if (name.trim() !== funnel.name) {
                    const renamed = await props.rename(funnel.sourceFunnelId, {
                      expectedRevision: funnel.revision,
                      name: name.trim(),
                    });
                    if (!renamed.ok) return renamed;
                    return props.saveDraft(funnel.sourceFunnelId, {
                      expectedRevision: renamed.funnel.revision,
                      content: draft,
                      note: note.trim() || null,
                    });
                  }
                  return props.saveDraft(funnel.sourceFunnelId, {
                    expectedRevision: funnel.revision,
                    content: draft,
                    note: note.trim() || null,
                  });
                }, "Draft saved.")
              }
            >
              Save draft
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={status.kind === "busy"}
              onClick={() => void run(() => props.reload(funnel.sourceFunnelId), "Reloaded the stored draft.")}
            >
              Reload
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={archived || status.kind === "busy" || dirty}
              onClick={() =>
                void run(
                  () =>
                    props.publish(funnel.sourceFunnelId, {
                      expectedRevision: funnel.revision,
                      note: note.trim() || null,
                    }),
                  "Published. The public route now serves this immutable revision."
                )
              }
            >
              Publish
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={archived || status.kind === "busy"}
              onClick={() =>
                void run(
                  () => props.archive(funnel.sourceFunnelId, { expectedRevision: funnel.revision }),
                  "Archived. The funnel is no longer publicly reachable."
                )
              }
            >
              Archive
            </Button>
          </div>
          {dirty ? (
            <p className="text-xs text-muted-foreground">Save the draft before publishing it.</p>
          ) : null}
        </div>

        <div className="space-y-4">
          <PreviewFrame testId="native-funnel-preview-desktop" label="Desktop preview" width="w-full">
            <NativeFunnelSurface
              content={draft}
              templateKey={funnel.templateKey}
              watermark="Draft preview — not published"
            />
          </PreviewFrame>
          <PreviewFrame testId="native-funnel-preview-mobile" label="Mobile preview" width="w-full max-w-[390px]">
            <NativeFunnelSurface
              content={draft}
              templateKey={funnel.templateKey}
              watermark="Draft preview — not published"
            />
          </PreviewFrame>
        </div>
      </section>

      <SchedulingCard funnel={funnel} />
      <AttributionCard funnel={funnel} />
      <RevisionList
        funnel={funnel}
        busy={status.kind === "busy"}
        onRestore={(revisionNumber) =>
          void run(
            () =>
              props.restore(funnel.sourceFunnelId, {
                expectedRevision: funnel.revision,
                revisionNumber,
                note: note.trim() || null,
              }),
            `Restored revision ${revisionNumber} into the draft.`
          )
        }
      />
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function PreviewFrame({
  testId,
  label,
  width,
  children,
}: {
  testId: string;
  label: string;
  width: string;
  children: ReactNode;
}) {
  return (
    <section data-testid={testId} className={`space-y-2 ${width}`}>
      <h2 className="text-sm font-medium">{label}</h2>
      <div className="overflow-hidden rounded-xl border border-border">{children}</div>
    </section>
  );
}

function SchedulingCard({ funnel }: { funnel: NativeFunnelView }) {
  return (
    <section data-testid="native-funnel-scheduling" className="space-y-2 rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-medium">Scheduling</h2>
      <p className="text-sm text-muted-foreground">
        Scheduling URL and CTA destination stay on{" "}
        <span className="font-mono text-xs">{funnel.scheduling.contractVersion}</span>, keyed by this
        funnel&apos;s own identity. A duplicate therefore gets its own scheduling settings and never
        inherits the original&apos;s.
      </p>
      <p className="font-mono text-xs">{funnel.scheduling.adminEndpoint}</p>
      <p className="text-xs text-muted-foreground">
        {funnel.scheduling.storeAvailable
          ? "The scheduling store is available on this deployment."
          : "The scheduling store is not part of this change. It arrives with the funnel scheduling settings PR."}
      </p>
    </section>
  );
}

function AttributionCard({ funnel }: { funnel: NativeFunnelView }) {
  return (
    <section data-testid="native-funnel-attribution" className="space-y-2 rounded-xl border border-border bg-card p-4">
      <h2 className="text-sm font-medium">Attribution identity</h2>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Funnel identity</dt>
          <dd className="font-mono text-xs">{funnel.attribution.sourceFunnelId}</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Campaign key</dt>
          <dd className="font-mono text-xs">{funnel.attribution.sourceCampaignId}</dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">
        Per-funnel counts are not projected here, and a duplicate never inherits this identity.
      </p>
    </section>
  );
}

function RevisionList({
  funnel,
  busy,
  onRestore,
}: {
  funnel: NativeFunnelView;
  busy: boolean;
  onRestore: (revisionNumber: number) => void;
}) {
  const templateLabel =
    NATIVE_FUNNEL_TEMPLATES.find((template) => template.key === funnel.templateKey)?.label ??
    funnel.templateKey;

  return (
    <section data-testid="native-funnel-revisions" className="space-y-3 rounded-xl border border-border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">Revision history</h2>
        <span className="text-xs text-muted-foreground">Template: {templateLabel}</span>
      </div>
      <ul className="divide-y divide-border text-sm">
        {funnel.revisions.map((revision) => (
          <li key={revision.revisionNumber} className="flex flex-wrap items-center gap-2 py-2">
            <span className="font-mono text-xs">#{revision.revisionNumber}</span>
            <span className="text-xs text-muted-foreground">{revision.kind}</span>
            {revision.revisionNumber === funnel.publishedRevisionNumber ? (
              <Badge variant="default">published</Badge>
            ) : null}
            {revision.restoredFrom !== null ? (
              <span className="text-xs text-muted-foreground">from #{revision.restoredFrom}</span>
            ) : null}
            {revision.note ? <span className="text-xs text-muted-foreground">{revision.note}</span> : null}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-auto"
              disabled={busy || funnel.lifecycle === "archived"}
              onClick={() => onRestore(revision.revisionNumber)}
            >
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}
