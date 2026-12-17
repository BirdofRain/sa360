"use client";

import { useEffect, useId, useState, type Dispatch, type SetStateAction } from "react";
import {
  cloneAgedVetLandingContent,
  validateAgedVetLandingContent,
  type AgedVetLandingContent,
  type LandingContentIssue,
} from "@sa360/shared";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { LandingEditorDocument, LandingEditorFailure } from "@/lib/landing-content/document";
import { writeLandingPreview } from "@/lib/landing-content/preview-storage";

type EditorResult = { ok: true; document: LandingEditorDocument } | LandingEditorFailure;

type ScalarKey = {
  [Key in keyof AgedVetLandingContent]: AgedVetLandingContent[Key] extends string ? Key : never;
}[keyof AgedVetLandingContent];

const FIELD_GROUPS: Array<{
  title: string;
  fields: Array<{ key: ScalarKey; label: string; multiline?: boolean }>;
}> = [
  {
    title: "Brand and header",
    fields: [
      { key: "brandName", label: "Brand name" },
      { key: "brandTagline", label: "Tagline" },
      { key: "headerPreviewLabel", label: "Preview link label" },
      { key: "headerHowItWorksLabel", label: "How it works link label" },
      { key: "headerPrimaryCtaLabel", label: "Header primary CTA" },
      { key: "headerSecondaryCtaLabel", label: "Header secondary CTA" },
    ],
  },
  {
    title: "Hero",
    fields: [
      { key: "heroEyebrow", label: "Eyebrow" },
      { key: "heroHeadline", label: "Headline" },
      { key: "heroSubheading", label: "Subheading", multiline: true },
      { key: "heroPrimaryCtaLabel", label: "Primary CTA" },
      { key: "heroSecondaryCtaLabel", label: "Secondary CTA" },
    ],
  },
  {
    title: "Aside",
    fields: [
      { key: "asideEyebrow", label: "Eyebrow" },
      { key: "asideHeadline", label: "Headline" },
      { key: "asideBody", label: "Body", multiline: true },
    ],
  },
  {
    title: "Request preview",
    fields: [
      { key: "previewEyebrow", label: "Eyebrow" },
      { key: "previewHeadline", label: "Headline" },
      { key: "previewDescription", label: "Description", multiline: true },
      { key: "previewTicketTitle", label: "Ticket title" },
      { key: "previewContinueCtaLabel", label: "Continue CTA" },
    ],
  },
  {
    title: "How it works",
    fields: [
      { key: "howItWorksEyebrow", label: "Eyebrow" },
      { key: "howItWorksHeadline", label: "Headline" },
    ],
  },
  {
    title: "Get started",
    fields: [
      { key: "inviteHeadline", label: "Invite headline" },
      { key: "inviteBody", label: "Invite body", multiline: true },
      { key: "invitePrimaryCtaLabel", label: "Invite primary CTA" },
      { key: "inviteSecondaryCtaLabel", label: "Invite secondary CTA" },
      { key: "accountHeadline", label: "Account headline" },
      { key: "accountBody", label: "Account body", multiline: true },
      { key: "accountPrimaryCtaLabel", label: "Account primary CTA" },
      { key: "accountSecondaryCtaLabel", label: "Account secondary link" },
    ],
  },
  {
    title: "FAQ",
    fields: [
      { key: "faqEyebrow", label: "Eyebrow" },
      { key: "faqHeadline", label: "Headline" },
    ],
  },
  {
    title: "Testimonials",
    fields: [
      { key: "testimonialsEyebrow", label: "Eyebrow" },
      { key: "testimonialsHeadline", label: "Headline" },
    ],
  },
  {
    title: "Footer",
    fields: [
      { key: "footerPrimary", label: "Primary line" },
      { key: "footerSecondary", label: "Secondary line" },
    ],
  },
];

const VISIBILITY: Array<{ key: keyof AgedVetLandingContent["sections"]; label: string }> = [
  { key: "heroProof", label: "Hero proof points" },
  { key: "aside", label: "Aside card" },
  { key: "preview", label: "Request preview" },
  { key: "howItWorks", label: "How it works" },
  { key: "getStarted", label: "Get started" },
  { key: "faq", label: "FAQ" },
  { key: "testimonials", label: "Testimonials" },
];

function formatRevisionTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date)} ET`;
}

function nextItemId(prefix: string, ids: string[]): string {
  let n = ids.length + 1;
  let id = `${prefix}-${n}`;
  while (ids.includes(id)) {
    n += 1;
    id = `${prefix}-${n}`;
  }
  return id;
}

export function LandingContentEditor({
  initial,
  saveDraft,
  publish,
  rollback,
  reload,
}: {
  initial: LandingEditorDocument;
  saveDraft: (input: { expectedGeneration: number; content: AgedVetLandingContent }) => Promise<EditorResult>;
  publish: (input: { expectedGeneration: number; note: string }) => Promise<EditorResult>;
  rollback: (input: { expectedGeneration: number; revision: number }) => Promise<EditorResult>;
  reload: () => Promise<EditorResult>;
}) {
  const [documentState, setDocumentState] = useState(initial);
  const [content, setContent] = useState<AgedVetLandingContent>(initial.draft);
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(initial.draft));
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [issues, setIssues] = useState<LandingContentIssue[]>([]);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const [viewport, setViewport] = useState<"desktop" | "mobile">("desktop");
  const [previewRev, setPreviewRev] = useState(0);
  const [rollbackRevision, setRollbackRevision] = useState(initial.revisions[0]?.revision ?? 1);
  const noteId = useId();
  const dirty = JSON.stringify(content) !== savedJson;

  useEffect(() => {
    writeLandingPreview(content);
    const handle = window.setTimeout(() => setPreviewRev((value) => value + 1), 200);
    return () => window.clearTimeout(handle);
  }, [content]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const onClick = (event: MouseEvent) => {
      const anchor = (event.target as Element | null)?.closest("a");
      if (!anchor) return;
      const href = anchor.getAttribute("href");
      if (!href || href.startsWith("#") || href.startsWith("/marketing/landing-preview")) return;
      if (!window.confirm("You have unsaved landing page edits. Leave without saving?")) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  function apply(next: LandingEditorDocument, status: string) {
    setDocumentState(next);
    setContent(next.draft);
    setSavedJson(JSON.stringify(next.draft));
    setIssues([]);
    setConflict(false);
    setMessage(status);
    if (next.revisions[0]) setRollbackRevision(next.revisions[0].revision);
  }

  function showFailure(result: LandingEditorFailure) {
    setMessage(result.message);
    setIssues(result.issues ?? []);
    setConflict(Boolean(result.conflict));
  }

  async function onSave() {
    const validated = validateAgedVetLandingContent(content);
    if (!validated.ok) {
      setIssues(validated.issues);
      setMessage("Fix the landing copy before saving.");
      return;
    }
    setBusy(true);
    const result = await saveDraft({ expectedGeneration: documentState.generation, content: validated.content });
    setBusy(false);
    if (!result.ok) {
      showFailure(result);
      return;
    }
    apply(result.document, "Draft saved. The public page is unchanged until you publish and the website flag is on.");
  }

  async function onPublish() {
    if (dirty) return;
    setBusy(true);
    const result = await publish({ expectedGeneration: documentState.generation, note });
    setBusy(false);
    if (!result.ok) {
      showFailure(result);
      return;
    }
    setNote("");
    apply(result.document, "Published revision stored. /get-started still uses the built-in copy until the publish flag is enabled.");
  }

  async function onRollback() {
    if (dirty) {
      setMessage("Save or discard unsaved edits before restoring a revision.");
      return;
    }
    setBusy(true);
    const result = await rollback({ expectedGeneration: documentState.generation, revision: rollbackRevision });
    setBusy(false);
    if (!result.ok) {
      showFailure(result);
      return;
    }
    apply(result.document, "Restored that revision into the draft and the published copy.");
  }

  async function onReload() {
    setBusy(true);
    const result = await reload();
    setBusy(false);
    if (!result.ok) {
      showFailure(result);
      return;
    }
    apply(result.document, "Loaded the latest saved draft.");
  }

  function updateScalar(key: ScalarKey, value: string) {
    setContent((current) => ({ ...current, [key]: value }));
  }

  return (
    <div className="grid min-w-0 gap-6 xl:grid-cols-[minmax(0,28rem)_minmax(0,1fr)]">
      <form
        className="min-w-0 space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void onSave();
        }}
      >
        <div className="rounded-xl border border-border bg-card p-4 text-sm">
          <p className="font-medium">Draft and published copy</p>
          <p className="mt-1 break-words text-muted-foreground">
            Plain text only. Colors, layout, and button destinations stay in the page. Nothing here changes
            /get-started until a published revision exists and SA360_LANDING_CONTENT_PUBLISHED_ENABLED is true.
          </p>
          <p className="mt-2 text-muted-foreground">
            Generation {documentState.generation}.{" "}
            {documentState.publishedRevision
              ? `Published revision ${documentState.publishedRevision}.`
              : "Nothing is published yet, so the live page uses the built-in copy."}
          </p>
          {dirty ? (
            <p role="status" className="mt-2 font-medium text-amber-700 dark:text-amber-300">
              Unsaved changes
            </p>
          ) : null}
        </div>

        {message ? (
          <p role="status" className="rounded-lg border border-border bg-muted px-3 py-2 text-sm">
            {message}
          </p>
        ) : null}
        {issues.length > 0 ? (
          <ul role="alert" className="space-y-1 rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-sm">
            {issues.slice(0, 8).map((issue) => (
              <li key={`${issue.path}:${issue.message}`}>
                {issue.path ? <span className="font-mono text-xs">{issue.path}: </span> : null}
                {issue.message}
              </li>
            ))}
          </ul>
        ) : null}
        {conflict ? (
          <Button type="button" variant="outline" disabled={busy} onClick={() => void onReload()}>
            Load the latest draft
          </Button>
        ) : null}

        <fieldset className="space-y-2 rounded-xl border border-border p-4">
          <legend className="px-1 text-sm font-medium">Section visibility</legend>
          {VISIBILITY.map((item) => (
            <label key={item.key} className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={content.sections[item.key]}
                onChange={(event) =>
                  setContent((current) => ({
                    ...current,
                    sections: { ...current.sections, [item.key]: event.target.checked },
                  }))
                }
              />
              {item.label}
            </label>
          ))}
        </fieldset>

        {FIELD_GROUPS.map((group) => (
          <details key={group.title} open={group.title === "Hero"} className="rounded-xl border border-border p-4">
            <summary className="cursor-pointer text-sm font-medium">{group.title}</summary>
            <div className="mt-3 space-y-3">
              {group.fields.map((field) => (
                <TextControl
                  key={field.key}
                  label={field.label}
                  multiline={field.multiline}
                  value={content[field.key]}
                  onChange={(value) => updateScalar(field.key, value)}
                />
              ))}
            </div>
          </details>
        ))}

        <details open className="rounded-xl border border-border p-4">
          <summary className="cursor-pointer text-sm font-medium">Lists</summary>
          <div className="mt-3 space-y-4">
            <ProofEditor content={content} setContent={setContent} />
            <StatEditor content={content} setContent={setContent} />
            <StepEditor content={content} setContent={setContent} />
            <BulletEditor content={content} setContent={setContent} />
            <FaqEditor content={content} setContent={setContent} />
            <TestimonialEditor content={content} setContent={setContent} />
          </div>
        </details>

        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={busy}>
            Save draft
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setContent(cloneAgedVetLandingContent())}
          >
            Load built-in copy
          </Button>
        </div>

        <div className="space-y-2 rounded-xl border border-border p-4">
          <Label htmlFor={noteId}>Publish note</Label>
          <Input id={noteId} value={note} maxLength={200} onChange={(event) => setNote(event.target.value)} />
          <Button type="button" disabled={busy || dirty} onClick={() => void onPublish()}>
            Publish saved draft
          </Button>
          {dirty ? <p className="text-xs text-muted-foreground">Save the draft before publishing.</p> : null}
        </div>

        <div className="space-y-2 rounded-xl border border-border p-4">
          <p className="text-sm font-medium">Revision history</p>
          {documentState.revisions.length === 0 ? (
            <p className="text-sm text-muted-foreground">Publish a draft to start revision history.</p>
          ) : (
            <>
              <ul className="space-y-2 text-sm">
                {documentState.revisions
                  .slice()
                  .reverse()
                  .map((revision) => (
                    <li key={revision.revision}>
                      <label className="flex items-start gap-2">
                        <input
                          type="radio"
                          name="landing-revision"
                          checked={rollbackRevision === revision.revision}
                          onChange={() => setRollbackRevision(revision.revision)}
                        />
                        <span>
                          Revision {revision.revision} · {revision.source}
                          {revision.rolledBackFrom ? ` from ${revision.rolledBackFrom}` : ""} ·{" "}
                          {formatRevisionTime(revision.publishedAt)}
                          {revision.note ? ` — ${revision.note}` : ""}
                        </span>
                      </label>
                    </li>
                  ))}
              </ul>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void onRollback()}>
                Restore selected revision
              </Button>
            </>
          )}
        </div>
      </form>

      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm font-medium">Preview</p>
          <div role="group" aria-label="Preview width" className="flex gap-2">
            <Button type="button" variant={viewport === "desktop" ? "default" : "outline"} aria-pressed={viewport === "desktop"} onClick={() => setViewport("desktop")}>
              Desktop
            </Button>
            <Button type="button" variant={viewport === "mobile" ? "default" : "outline"} aria-pressed={viewport === "mobile"} onClick={() => setViewport("mobile")}>
              Mobile
            </Button>
          </div>
        </div>
        <div className="max-w-full overflow-x-auto rounded-xl border border-border bg-[#071422]">
          <iframe
            title="Landing page preview"
            data-viewport={viewport}
            src={`/marketing/landing-preview?rev=${previewRev}`}
            style={{ width: viewport === "mobile" ? 390 : 1120, height: 780 }}
            className="max-w-none border-0"
          />
        </div>
      </div>
    </div>
  );
}

function TextControl({
  label,
  value,
  onChange,
  multiline = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
}) {
  const id = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      {multiline ? (
        <Textarea id={id} value={value} rows={4} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </div>
  );
}

function ProofEditor({
  content,
  setContent,
}: {
  content: AgedVetLandingContent;
  setContent: Dispatch<SetStateAction<AgedVetLandingContent>>;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Proof points</p>
      {content.proofPoints.map((point, index) => (
        <Input
          key={point.id}
          aria-label={`Proof point ${index + 1}`}
          value={point.text}
          onChange={(event) =>
            setContent((current) => ({
              ...current,
              proofPoints: current.proofPoints.map((item) => (item.id === point.id ? { ...item, text: event.target.value } : item)),
            }))
          }
        />
      ))}
    </div>
  );
}

function StatEditor({
  content,
  setContent,
}: {
  content: AgedVetLandingContent;
  setContent: Dispatch<SetStateAction<AgedVetLandingContent>>;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Aside stats</p>
      {content.stats.map((stat, index) => (
        <div key={stat.id} className="grid grid-cols-2 gap-2">
          <Input
            aria-label={`Stat ${index + 1} label`}
            value={stat.label}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                stats: current.stats.map((item) => (item.id === stat.id ? { ...item, label: event.target.value } : item)),
              }))
            }
          />
          <Input
            aria-label={`Stat ${index + 1} value`}
            value={stat.value}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                stats: current.stats.map((item) => (item.id === stat.id ? { ...item, value: event.target.value } : item)),
              }))
            }
          />
        </div>
      ))}
    </div>
  );
}

function StepEditor({
  content,
  setContent,
}: {
  content: AgedVetLandingContent;
  setContent: Dispatch<SetStateAction<AgedVetLandingContent>>;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Steps</p>
      {content.steps.map((step, index) => (
        <div key={step.id} className="space-y-1">
          <Input
            aria-label={`Step ${index + 1} title`}
            value={step.title}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                steps: current.steps.map((item) => (item.id === step.id ? { ...item, title: event.target.value } : item)),
              }))
            }
          />
          <Textarea
            aria-label={`Step ${index + 1} body`}
            value={step.body}
            rows={2}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                steps: current.steps.map((item) => (item.id === step.id ? { ...item, body: event.target.value } : item)),
              }))
            }
          />
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={content.steps.length >= 6}
          onClick={() =>
            setContent((current) => ({
              ...current,
              steps: [
                ...current.steps,
                { id: nextItemId("step", current.steps.map((step) => step.id)), title: "New step", body: "Describe this step." },
              ],
            }))
          }
        >
          Add step
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={content.steps.length <= 3}
          onClick={() => setContent((current) => ({ ...current, steps: current.steps.slice(0, -1) }))}
        >
          Remove last step
        </Button>
      </div>
    </div>
  );
}

function BulletEditor({
  content,
  setContent,
}: {
  content: AgedVetLandingContent;
  setContent: Dispatch<SetStateAction<AgedVetLandingContent>>;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Account bullets</p>
      {content.accountBullets.map((bullet, index) => (
        <Input
          key={bullet.id}
          aria-label={`Account bullet ${index + 1}`}
          value={bullet.text}
          onChange={(event) =>
            setContent((current) => ({
              ...current,
              accountBullets: current.accountBullets.map((item) =>
                item.id === bullet.id ? { ...item, text: event.target.value } : item
              ),
            }))
          }
        />
      ))}
    </div>
  );
}

function FaqEditor({
  content,
  setContent,
}: {
  content: AgedVetLandingContent;
  setContent: Dispatch<SetStateAction<AgedVetLandingContent>>;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">FAQ</p>
      {content.faqItems.map((item, index) => (
        <div key={item.id} className="space-y-1">
          <Input
            aria-label={`FAQ ${index + 1} question`}
            value={item.question}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                faqItems: current.faqItems.map((entry) =>
                  entry.id === item.id ? { ...entry, question: event.target.value } : entry
                ),
              }))
            }
          />
          <Textarea
            aria-label={`FAQ ${index + 1} answer`}
            value={item.answer}
            rows={2}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                faqItems: current.faqItems.map((entry) =>
                  entry.id === item.id ? { ...entry, answer: event.target.value } : entry
                ),
              }))
            }
          />
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={content.faqItems.length >= 8}
          onClick={() =>
            setContent((current) => ({
              ...current,
              faqItems: [
                ...current.faqItems,
                { id: nextItemId("faq", current.faqItems.map((item) => item.id)), question: "", answer: "" },
              ],
            }))
          }
        >
          Add question
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={content.faqItems.length === 0}
          onClick={() => setContent((current) => ({ ...current, faqItems: current.faqItems.slice(0, -1) }))}
        >
          Remove last question
        </Button>
      </div>
    </div>
  );
}

function TestimonialEditor({
  content,
  setContent,
}: {
  content: AgedVetLandingContent;
  setContent: Dispatch<SetStateAction<AgedVetLandingContent>>;
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">Testimonials</p>
      {content.testimonials.map((item, index) => (
        <div key={item.id} className="space-y-1">
          <Textarea
            aria-label={`Testimonial ${index + 1} quote`}
            value={item.quote}
            rows={2}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                testimonials: current.testimonials.map((entry) =>
                  entry.id === item.id ? { ...entry, quote: event.target.value } : entry
                ),
              }))
            }
          />
          <Input
            aria-label={`Testimonial ${index + 1} name`}
            value={item.name}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                testimonials: current.testimonials.map((entry) =>
                  entry.id === item.id ? { ...entry, name: event.target.value } : entry
                ),
              }))
            }
          />
          <Input
            aria-label={`Testimonial ${index + 1} role`}
            value={item.role}
            onChange={(event) =>
              setContent((current) => ({
                ...current,
                testimonials: current.testimonials.map((entry) =>
                  entry.id === item.id ? { ...entry, role: event.target.value } : entry
                ),
              }))
            }
          />
        </div>
      ))}
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={content.testimonials.length >= 6}
          onClick={() =>
            setContent((current) => ({
              ...current,
              testimonials: [
                ...current.testimonials,
                {
                  id: nextItemId("quote", current.testimonials.map((item) => item.id)),
                  quote: "",
                  name: "",
                  role: "",
                },
              ],
            }))
          }
        >
          Add testimonial
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={content.testimonials.length === 0}
          onClick={() => setContent((current) => ({ ...current, testimonials: current.testimonials.slice(0, -1) }))}
        >
          Remove last testimonial
        </Button>
      </div>
    </div>
  );
}
