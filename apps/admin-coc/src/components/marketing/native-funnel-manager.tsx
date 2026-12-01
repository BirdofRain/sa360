"use client";

import { useState } from "react";
import Link from "next/link";

import {
  NATIVE_FUNNEL_LIMIT,
  NATIVE_FUNNEL_TEMPLATES,
  normalizeNativeFunnelSlug,
  slugMessage,
  type NativeFunnelView,
} from "@sa360/shared";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { NativeFunnelListResult, NativeFunnelResult } from "@/lib/native-funnels/api";

/**
 * Native funnel list, create, and duplicate.
 *
 * A duplicate is requested without a route: the API allocates the next free
 * `/f/{slug}` so two operators cannot race each other onto the same route.
 */

export type NativeFunnelManagerProps = {
  initial: NativeFunnelView[];
  create: (input: { name: string; slug: string; templateKey: string }) => Promise<NativeFunnelResult>;
  duplicate: (
    sourceFunnelId: string,
    input?: { requestedSlug?: string | null; requestedName?: string | null }
  ) => Promise<NativeFunnelResult>;
  reload: (includeArchived: boolean) => Promise<NativeFunnelListResult>;
};

export function NativeFunnelManager(props: NativeFunnelManagerProps) {
  const [funnels, setFunnels] = useState(props.initial);
  const [includeArchived, setIncludeArchived] = useState(false);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [templateKey, setTemplateKey] = useState(NATIVE_FUNNEL_TEMPLATES[0]?.key ?? "lal_basic_lead_capture");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const slugCheck = slug.trim() ? normalizeNativeFunnelSlug(slug) : null;
  const slugPreview = slugCheck?.ok ? slugCheck.publicRoute : null;
  const slugProblem = slugCheck && !slugCheck.ok ? slugMessage(slugCheck.reason) : null;

  async function refresh(next: boolean) {
    setBusy(true);
    setError(null);
    const result = await props.reload(next);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setIncludeArchived(next);
    setFunnels(result.funnels);
  }

  async function submitCreate() {
    setBusy(true);
    setError(null);
    setMessage(null);
    const result = await props.create({ name: name.trim(), slug: slug.trim(), templateKey });
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setName("");
    setSlug("");
    setMessage(`Created ${result.funnel.publicRoute} as an unpublished draft.`);
    setFunnels([result.funnel, ...funnels]);
  }

  async function submitDuplicate(funnel: NativeFunnelView) {
    setBusy(true);
    setError(null);
    setMessage(null);
    const result = await props.duplicate(funnel.sourceFunnelId);
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setMessage(
      `Duplicated to ${result.funnel.publicRoute}. It is unpublished, has its own identity, and lead delivery is off.`
    );
    setFunnels([result.funnel, ...funnels]);
  }

  return (
    <div className="space-y-6">
      <p className="max-w-3xl text-sm text-muted-foreground">
        Native funnels are hosted by Life Agent Launch. Existing LeadCapture-hosted funnels are
        unchanged and are still managed in their own provider. Creating or duplicating here never
        calls an external provider, never publishes by itself, and never turns on lead delivery.
      </p>

      {error ? (
        <p data-testid="native-funnel-manager-error" role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-3 text-sm">
          {error}
        </p>
      ) : null}
      {message ? (
        <p data-testid="native-funnel-manager-status" className="rounded-xl border border-border bg-card p-3 text-sm">
          {message}
        </p>
      ) : null}

      <section className="space-y-4 rounded-xl border border-border bg-card p-4">
        <h2 className="text-sm font-medium">New native funnel</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="native-funnel-name">Name</Label>
            <Input
              id="native-funnel-name"
              value={name}
              maxLength={NATIVE_FUNNEL_LIMIT.name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="native-funnel-slug">Public route</Label>
            <Input
              id="native-funnel-slug"
              value={slug}
              placeholder="vet-mortgage-protection"
              maxLength={80}
              onChange={(event) => setSlug(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {slugProblem ?? (slugPreview ? `Serves ${slugPreview}` : "2–63 lowercase letters, digits, and hyphens.")}
            </p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="native-funnel-template">Template</Label>
            <select
              id="native-funnel-template"
              className="h-9 w-full rounded-md border border-input bg-transparent px-3 text-sm"
              value={templateKey}
              onChange={(event) => setTemplateKey(event.target.value as typeof templateKey)}
            >
              {NATIVE_FUNNEL_TEMPLATES.map((template) => (
                <option key={template.key} value={template.key}>
                  {template.label}
                </option>
              ))}
            </select>
          </div>
        </div>
        <Button
          type="button"
          disabled={busy || !name.trim() || !slugPreview}
          onClick={() => void submitCreate()}
        >
          Create draft
        </Button>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-medium">Native funnels</h2>
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void refresh(!includeArchived)}>
            {includeArchived ? "Hide archived" : "Show archived"}
          </Button>
        </div>
        {funnels.length === 0 ? (
          <p data-testid="native-funnel-empty" className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
            No native funnels yet. Create one above; it starts as an unpublished draft.
          </p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {funnels.map((funnel) => (
              <li key={funnel.sourceFunnelId} className="flex flex-wrap items-center gap-3 p-4 text-sm">
                <span className="font-medium">{funnel.name}</span>
                <span className="font-mono text-xs">{funnel.publicRoute}</span>
                <Badge variant={funnel.lifecycle === "published" ? "default" : "secondary"}>
                  {funnel.lifecycle}
                </Badge>
                {funnel.duplicatedFromSourceFunnelId ? (
                  <span className="text-xs text-muted-foreground">duplicate</span>
                ) : null}
                <span className="text-xs text-muted-foreground">
                  delivery {funnel.leadDeliveryEnabled ? "on" : "off"}
                </span>
                <div className="ml-auto flex gap-2">
                  <Link
                    href={`/marketing/native-funnels/${encodeURIComponent(funnel.sourceFunnelId)}`}
                    className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-sm"
                  >
                    Edit
                  </Link>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy || funnel.lifecycle === "archived"}
                    onClick={() => void submitDuplicate(funnel)}
                  >
                    Duplicate
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
