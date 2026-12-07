"use client";

import type { FunnelOperatorSettingsAdminDto } from "@sa360/shared";
import { useEffect, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export type SourceFunnelSchedulingPanelProps = {
  sourceFunnelId: string;
  loadAction: (sourceFunnelId: string) => Promise<{ ok: true; settings: FunnelOperatorSettingsAdminDto } | { ok: false; error: string }>;
  saveAction: (
    sourceFunnelId: string,
    input: {
      expectedRevision: number;
      schedulingUrl: string | null;
      ctaEnabled: boolean;
      ctaLabel: string | null;
    }
  ) => Promise<{ ok: true; settings: FunnelOperatorSettingsAdminDto } | { ok: false; error: string }>;
  publishAction: (
    sourceFunnelId: string,
    expectedRevision: number
  ) => Promise<{ ok: true; settings: FunnelOperatorSettingsAdminDto } | { ok: false; error: string }>;
  rollbackAction: (
    sourceFunnelId: string,
    expectedRevision: number
  ) => Promise<{ ok: true; settings: FunnelOperatorSettingsAdminDto } | { ok: false; error: string }>;
};

export function SourceFunnelSchedulingPanel({
  sourceFunnelId,
  loadAction,
  saveAction,
  publishAction,
  rollbackAction,
}: SourceFunnelSchedulingPanelProps) {
  const [pending, startTransition] = useTransition();
  const [settings, setSettings] = useState<FunnelOperatorSettingsAdminDto | null>(null);
  const [schedulingUrl, setSchedulingUrl] = useState("");
  const [ctaEnabled, setCtaEnabled] = useState(false);
  const [ctaLabel, setCtaLabel] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    startTransition(async () => {
      const result = await loadAction(sourceFunnelId);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSettings(result.settings);
      setSchedulingUrl(result.settings.draft.schedulingUrl ?? "");
      setCtaEnabled(result.settings.draft.ctaEnabled);
      setCtaLabel(result.settings.draft.ctaLabel ?? "");
    });
  }, [loadAction, sourceFunnelId]);

  function apply(result: { ok: true; settings: FunnelOperatorSettingsAdminDto }) {
    setSettings(result.settings);
    setSchedulingUrl(result.settings.draft.schedulingUrl ?? "");
    setCtaEnabled(result.settings.draft.ctaEnabled);
    setCtaLabel(result.settings.draft.ctaLabel ?? "");
  }

  function saveDraft() {
    if (!settings) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await saveAction(sourceFunnelId, {
        expectedRevision: settings.revision,
        schedulingUrl: schedulingUrl.trim() ? schedulingUrl.trim() : null,
        ctaEnabled,
        ctaLabel: ctaEnabled ? ctaLabel.trim() : null,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      apply(result);
      setSuccess(
        result.settings.preview.schedulingHost
          ? `Draft saved. Preview destination: ${result.settings.preview.schedulingHost}${result.settings.preview.schedulingPathPrefix ?? ""}`
          : "Draft saved."
      );
    });
  }

  function publish() {
    if (!settings) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await publishAction(sourceFunnelId, settings.revision);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      apply(result);
      setSuccess(`Published revision ${result.settings.configVersion}. The public funnel can read this destination.`);
    });
  }

  function rollback() {
    if (!settings) return;
    if (!window.confirm("Roll back to the previous published scheduling link?")) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await rollbackAction(sourceFunnelId, settings.revision);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      apply(result);
      setSuccess("Rolled back to the previous published scheduling settings.");
    });
  }

  if (!settings) {
    return <p className="mt-2 text-xs text-muted-foreground">Loading scheduling settings…</p>;
  }

  return (
    <div className="mt-3 rounded-md border border-slate-200 bg-slate-50/80 p-3" data-testid="source-funnel-scheduling-panel">
      <p className="text-xs font-semibold text-slate-900">Scheduling destination</p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Published config v{settings.configVersion}
        {settings.published.publishedAt ? ` · last published ${new Date(settings.published.publishedAt).toLocaleString()}` : " · not published yet"}
      </p>
      <div className="mt-2 grid gap-2">
        <div className="grid gap-1">
          <Label htmlFor={`scheduling-url-${sourceFunnelId}`}>Https scheduling link</Label>
          <Input
            id={`scheduling-url-${sourceFunnelId}`}
            value={schedulingUrl}
            onChange={(event) => setSchedulingUrl(event.target.value)}
            disabled={pending}
            className="font-mono text-xs"
            placeholder="https://api.leadconnectorhq.com/widget/booking/…"
            spellCheck={false}
          />
          {settings.preview.schedulingHost ? (
            <p className="text-xs text-muted-foreground" data-testid="scheduling-preview-host">
              Preview host: <span className="font-mono text-slate-900">{settings.preview.schedulingHost}</span>
            </p>
          ) : null}
        </div>
        <label className="flex items-center gap-2 text-xs text-slate-900">
          <input
            type="checkbox"
            checked={ctaEnabled}
            disabled={pending}
            onChange={(event) => setCtaEnabled(event.target.checked)}
          />
          Show optional post-submit CTA
        </label>
        {ctaEnabled ? (
          <div className="grid gap-1">
            <Label htmlFor={`cta-label-${sourceFunnelId}`}>CTA label</Label>
            <Input
              id={`cta-label-${sourceFunnelId}`}
              value={ctaLabel}
              disabled={pending}
              onChange={(event) => setCtaLabel(event.target.value)}
              className="text-xs"
            />
          </div>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" disabled={pending} onClick={saveDraft}>
          Save draft
        </Button>
        <Button type="button" size="sm" variant="secondary" disabled={pending} onClick={publish}>
          Publish
        </Button>
        {settings.configVersion > 0 ? (
          <Button type="button" size="sm" variant="outline" disabled={pending} onClick={rollback}>
            Rollback
          </Button>
        ) : null}
      </div>
      {error ? <p className="mt-2 text-xs text-destructive">{error}</p> : null}
      {success ? <p className="mt-2 text-xs text-emerald-800">{success}</p> : null}
    </div>
  );
}