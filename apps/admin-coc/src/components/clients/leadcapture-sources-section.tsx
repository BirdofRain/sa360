"use client";

import {
  CAMPAIGN_LEAD_TYPE_KEYS,
  CAMPAIGN_LEAD_TYPE_LABELS,
  campaignLeadTypeNiche,
  isCampaignLeadTypeKey,
} from "@sa360/shared";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  customDomainHostsForPageSlug,
  LEADCAPTURE_CUSTOM_DOMAIN_SLUG_MULTIPLE_HOSTS,
  LEADCAPTURE_CUSTOM_DOMAIN_SLUG_USE_FULL_URL,
  LEADCAPTURE_SLUG_PREVIEW_LABEL,
  LEADCAPTURE_SOURCES_CUSTOM_DOMAIN_REQUIRED,
  LEADCAPTURE_SOURCES_CUSTOM_EXAMPLE_URL,
  LEADCAPTURE_SOURCES_HELPER_PRIMARY,
  LEADCAPTURE_SOURCES_STANDARD_EXAMPLE_SLUG,
  LEADCAPTURE_SOURCES_STANDARD_EXAMPLE_URL,
  LEADCAPTURE_URL_PREVIEW_LABEL,
  previewLeadCaptureAssociateInput,
} from "@/lib/clients/leadcapture-page-url";
import { SourceFunnelSchedulingPanel, type SourceFunnelSchedulingPanelProps } from "@/components/clients/source-funnel-scheduling-panel";
import {
  associateSuccessMessage,
  CLEAR_ASSOCIATION_CONFIRM_COPY,
  clearSuccessMessage,
  confirmSuccessMessage,
  formatSourceFunnelLeadTimestamp,
  LEADCAPTURE_SOURCES_EMPTY_INPUT,
  operatorSafeSourceFunnelError,
  partitionClientSourceFunnels,
  reassignConfirmCopy,
  reassignSuccessMessage,
  SOURCE_FUNNEL_NO_LEAD_YET,
  sourceFunnelAssociationLabel,
  sourceFunnelDisplayName,
  sourceFunnelMatchEvidence,
  sourceFunnelNicheLabel,
  sourceFunnelObservationLabel,
  sourceFunnelPageIdentity,
  type AssociateSourceFunnelResult,
  type ClearSourceFunnelSuccess,
  type ConfigureSourceFunnelLeadTypeSuccess,
  type ConfirmSourceFunnelSuccess,
  type ReassignSourceFunnelSuccess,
  type SourceFunnelAdminItem,
  type SourceFunnelOriginConflict,
} from "@/lib/clients/source-funnels";

export type LeadCaptureSourcesListAction = (
  clientAccountId: string
) => Promise<{ ok: true; items: SourceFunnelAdminItem[] } | { ok: false; error: string }>;

export type LeadCaptureSourcesAssociateAction = (
  clientAccountId: string,
  pageUrlOrSlug: string
) => Promise<AssociateSourceFunnelResult>;

export type LeadCaptureSourcesConfirmAction = (
  sourceFunnelId: string,
  originClientAccountId: string
) => Promise<ConfirmSourceFunnelSuccess | SourceFunnelOriginConflict | { ok: false; error: string }>;

export type LeadCaptureSourcesReassignAction = (
  sourceFunnelId: string,
  originClientAccountId: string
) => Promise<ReassignSourceFunnelSuccess | { ok: false; error: string }>;

export type LeadCaptureSourcesClearAction = (
  sourceFunnelId: string
) => Promise<ClearSourceFunnelSuccess | { ok: false; error: string }>;

export type LeadCaptureSourcesLeadTypeAction = (
  sourceFunnelId: string,
  leadTypeKey: string | null
) => Promise<ConfigureSourceFunnelLeadTypeSuccess | { ok: false; error: string }>;

const LEAD_TYPE_OPTIONS = [
  { key: "", label: "Not set" },
  ...CAMPAIGN_LEAD_TYPE_KEYS.map((key) => ({ key, label: CAMPAIGN_LEAD_TYPE_LABELS[key] })),
];

export type LeadCaptureSourcesSectionProps = {
  clientAccountId: string;
  clientDisplayName: string;
  initialItems: SourceFunnelAdminItem[];
  loadError?: string | null;
  listAction: LeadCaptureSourcesListAction;
  associateAction: LeadCaptureSourcesAssociateAction;
  confirmAction: LeadCaptureSourcesConfirmAction;
  reassignAction: LeadCaptureSourcesReassignAction;
  clearAction: LeadCaptureSourcesClearAction;
  configureLeadTypeAction?: LeadCaptureSourcesLeadTypeAction;
  schedulingPanel?: Omit<SourceFunnelSchedulingPanelProps, "sourceFunnelId">;
};

export function LeadCaptureSourcesSection({
  clientAccountId,
  clientDisplayName,
  initialItems,
  loadError = null,
  listAction,
  associateAction,
  confirmAction,
  reassignAction,
  clearAction,
  configureLeadTypeAction,
  schedulingPanel,
}: LeadCaptureSourcesSectionProps) {
  const router = useRouter();
  const [items, setItems] = useState(initialItems);
  const [pageUrlOrSlug, setPageUrlOrSlug] = useState("");
  const [error, setError] = useState<string | null>(loadError);
  const [success, setSuccess] = useState<string | null>(null);
  const [conflict, setConflict] = useState<SourceFunnelOriginConflict | null>(null);
  const [pending, startTransition] = useTransition();

  const { confirmed, suggested } = partitionClientSourceFunnels(items);
  const associatePreview = previewLeadCaptureAssociateInput(pageUrlOrSlug);
  const customDomainSlugHosts =
    associatePreview.kind === "slug"
      ? customDomainHostsForPageSlug(associatePreview.pageSlug, items)
      : [];

  function associate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = pageUrlOrSlug.trim();
    if (!value) {
      setSuccess(null);
      setConflict(null);
      setError(LEADCAPTURE_SOURCES_EMPTY_INPUT);
      return;
    }
    setError(null);
    setSuccess(null);
    setConflict(null);
    startTransition(async () => {
      const result = await associateAction(clientAccountId, value);
      if (!result.ok) {
        if ("code" in result && result.code === "confirm_requires_explicit_reassign") {
          setConflict(result);
          setError(null);
          return;
        }
        setError(operatorSafeSourceFunnelError(result.error));
        return;
      }
      setPageUrlOrSlug("");
      setSuccess(
        associateSuccessMessage({
          created: result.created,
          backfilledInventoryCount: result.backfilledInventoryCount,
          firstSeenAt: result.item.firstSeenAt,
        })
      );
      const listed = await listAction(clientAccountId);
      if (listed.ok) setItems(listed.items);
      router.refresh();
    });
  }

  function confirmSuggested(item: SourceFunnelAdminItem) {
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await confirmAction(item.id, clientAccountId);
      if (!result.ok) {
        setError(operatorSafeSourceFunnelError(result.error));
        return;
      }
      setSuccess(confirmSuccessMessage(result.backfilledInventoryCount));
      const listed = await listAction(clientAccountId);
      if (listed.ok) setItems(listed.items);
      router.refresh();
    });
  }

  function requestReassign() {
    if (!conflict) return;
    const currentOwner = conflict.currentOriginClientDisplayName?.trim() || "another client";
    if (
      !window.confirm(
        reassignConfirmCopy({
          currentOwner,
          newOwner: clientDisplayName,
        })
      )
    ) {
      return;
    }
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await reassignAction(conflict.sourceFunnelId, clientAccountId);
      if (!result.ok) {
        setError(operatorSafeSourceFunnelError(result.error));
        return;
      }
      setConflict(null);
      setPageUrlOrSlug("");
      setSuccess(reassignSuccessMessage(result));
      const listed = await listAction(clientAccountId);
      if (listed.ok) setItems(listed.items);
      router.refresh();
    });
  }

  function configureLeadType(item: SourceFunnelAdminItem, leadTypeKey: string | null) {
    if (!configureLeadTypeAction) return;
    if ((item.leadTypeKey ?? null) === leadTypeKey) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await configureLeadTypeAction(item.id, leadTypeKey);
      if (!result.ok) {
        setError(operatorSafeSourceFunnelError(result.error));
        return;
      }
      setItems((current) => current.map((row) => (row.id === item.id ? result.item : row)));
      setSuccess(
        leadTypeKey
          ? `Lead Type saved as ${result.item.leadTypeLabel ?? leadTypeKey}. Client ownership was not changed.`
          : "Lead Type cleared. Client ownership was not changed."
      );
      router.refresh();
    });
  }

  function removeAssociation(item: SourceFunnelAdminItem) {
    if (!window.confirm(CLEAR_ASSOCIATION_CONFIRM_COPY)) return;
    setError(null);
    setSuccess(null);
    startTransition(async () => {
      const result = await clearAction(item.id);
      if (!result.ok) {
        setError(operatorSafeSourceFunnelError(result.error));
        return;
      }
      setSuccess(clearSuccessMessage(result.clearedInventoryCount));
      const listed = await listAction(clientAccountId);
      if (listed.ok) setItems(listed.items);
      router.refresh();
    });
  }

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 shadow-[0_1px_0_rgba(15,23,42,0.04)]">
      <h3 className="text-sm font-semibold text-slate-900">LeadCapture Sources</h3>
      <p className="mt-0.5 text-xs text-muted-foreground">
        Associate the LeadCapture pages that generate leads for this client. A client can have
        more than one source page.
      </p>

      <form onSubmit={associate} className="mt-3 grid gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor="leadcapture-page-url-or-slug">Page URL or slug</Label>
          <Input
            id="leadcapture-page-url-or-slug"
            name="pageUrlOrSlug"
            value={pageUrlOrSlug}
            onChange={(event) => setPageUrlOrSlug(event.target.value)}
            placeholder="dn_omzoj"
            disabled={pending}
            className="font-mono text-xs"
            autoComplete="off"
          />
          <p className="text-xs text-muted-foreground">{LEADCAPTURE_SOURCES_HELPER_PRIMARY}</p>
          <p className="text-xs text-muted-foreground">{LEADCAPTURE_SOURCES_CUSTOM_DOMAIN_REQUIRED}</p>
          <ul className="text-xs text-muted-foreground">
            <li>
              Standard hosted:{" "}
              <span className="font-mono">
                {LEADCAPTURE_SOURCES_STANDARD_EXAMPLE_SLUG} or {LEADCAPTURE_SOURCES_STANDARD_EXAMPLE_URL}
              </span>
            </li>
            <li>
              Custom domain:{" "}
              <span className="font-mono">{LEADCAPTURE_SOURCES_CUSTOM_EXAMPLE_URL}</span>
            </li>
          </ul>
          {associatePreview.kind === "slug" ? (
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2" role="status">
              <p className="text-xs text-slate-700">{LEADCAPTURE_SLUG_PREVIEW_LABEL}</p>
              <p className="mt-0.5 font-mono text-xs text-slate-900">{associatePreview.parentUrlKey}</p>
            </div>
          ) : null}
          {associatePreview.kind === "url" ? (
            <div className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2" role="status">
              <p className="text-xs text-slate-700">{LEADCAPTURE_URL_PREVIEW_LABEL}</p>
              <p className="mt-0.5 font-mono text-xs text-slate-900">{associatePreview.parentUrlKey}</p>
            </div>
          ) : null}
          {customDomainSlugHosts.length === 1 ? (
            <div className="rounded-md border border-amber-300 bg-amber-50/70 px-2.5 py-2" role="status">
              <p className="text-xs text-amber-950">An observed source with this slug already exists on:</p>
              <p className="mt-0.5 font-mono text-xs text-amber-950">{customDomainSlugHosts[0]}</p>
              <p className="mt-1 text-xs text-amber-950">{LEADCAPTURE_CUSTOM_DOMAIN_SLUG_USE_FULL_URL}</p>
            </div>
          ) : null}
          {customDomainSlugHosts.length > 1 ? (
            <div className="rounded-md border border-amber-300 bg-amber-50/70 px-2.5 py-2" role="status">
              <p className="text-xs text-amber-950">{LEADCAPTURE_CUSTOM_DOMAIN_SLUG_MULTIPLE_HOSTS}</p>
              <ul className="mt-1 space-y-0.5">
                {customDomainSlugHosts.map((host) => (
                  <li key={host} className="font-mono text-xs text-amber-950">
                    {host}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <div>
          <Button type="submit" disabled={pending}>
            {pending ? "Associating…" : "Associate source"}
          </Button>
        </div>
      </form>

      {error ? (
        <p className="mt-3 text-sm text-amber-900" role="alert">
          {error}
        </p>
      ) : null}
      {success ? (
        <p className="mt-3 text-sm text-emerald-800" role="status">
          {success}
        </p>
      ) : null}

      {conflict ? (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50/60 p-3" role="alert">
          <p className="text-sm font-medium text-amber-950">
            This LeadCapture source is already associated with:
          </p>
          <p className="mt-1 text-sm text-amber-950">
            {conflict.currentOriginClientDisplayName?.trim() || conflict.currentOriginClientAccountId}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => setConflict(null)}
            >
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={pending} onClick={requestReassign}>
              Reassign to Current Client
            </Button>
          </div>
        </div>
      ) : null}

      <div className="mt-4">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
          Associated sources ({confirmed.length})
        </h4>
        {configureLeadTypeAction ? (
          <p className="mt-0.5 text-xs text-muted-foreground">
            Lead Type determines how incoming leads from this source are classified. It does not
            enable lead delivery.
          </p>
        ) : null}
        {confirmed.length === 0 ? (
          loadError ? (
            <p className="mt-2 text-sm text-amber-900" role="status">
              Associated sources could not be loaded. They are not treated as missing.
            </p>
          ) : (
            <p className="mt-2 text-sm text-muted-foreground">
              No LeadCapture sources associated yet. Associate a page slug or URL above. The form
              stays available so additional pages can be added.
            </p>
          )
        ) : (
          <ul className="mt-2 space-y-2">
            {confirmed.map((item) => (
              <SourceFunnelRow
                key={item.id}
                item={item}
                pending={pending}
                onRemove={() => removeAssociation(item)}
                onLeadTypeChange={
                  configureLeadTypeAction
                    ? (leadTypeKey) => configureLeadType(item, leadTypeKey)
                    : undefined
                }
                schedulingPanel={schedulingPanel}
              />
            ))}
          </ul>
        )}
      </div>

      {suggested.length > 0 ? (
        <div className="mt-4">
          <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
            Suggested sources
          </h4>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Suggestion is not ownership. Confirm only after a human verifies the page belongs to
            this client.
          </p>
          <ul className="mt-2 space-y-2">
            {suggested.map((item) => (
              <SourceFunnelRow
                key={item.id}
                item={item}
                pending={pending}
                suggested
                onConfirm={() => confirmSuggested(item)}
              />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function SourceFunnelRow({
  item,
  pending,
  suggested = false,
  onConfirm,
  onRemove,
  onLeadTypeChange,
  schedulingPanel,
}: {
  item: SourceFunnelAdminItem;
  pending: boolean;
  suggested?: boolean;
  onConfirm?: () => void;
  onRemove?: () => void;
  onLeadTypeChange?: (leadTypeKey: string | null) => void;
  schedulingPanel?: Omit<SourceFunnelSchedulingPanelProps, "sourceFunnelId">;
}) {
  const niche = sourceFunnelNicheLabel(item.nicheKey);
  const identity = sourceFunnelPageIdentity(item);
  const evidence = sourceFunnelMatchEvidence(item);
  const firstLead = formatSourceFunnelLeadTimestamp(item.firstSeenAt);
  const lastLead = formatSourceFunnelLeadTimestamp(item.lastSeenAt);

  return (
    <li className="rounded-md border border-slate-100 px-3 py-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-slate-900">{sourceFunnelDisplayName(item)}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            {niche ? <Badge variant="outline">{niche}</Badge> : null}
            <Badge variant={suggested ? "secondary" : "outline"}>
              {sourceFunnelAssociationLabel(item)}
            </Badge>
            <Badge variant="outline">{sourceFunnelObservationLabel(item)}</Badge>
          </div>
          <dl className="mt-1.5 grid gap-x-3 gap-y-0.5 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
            <dt className="text-muted-foreground">{identity.hostLabel}</dt>
            <dd className="break-all font-mono text-slate-900">{identity.hostname ?? "—"}</dd>
            <dt className="text-muted-foreground">Page</dt>
            <dd className="break-all font-mono text-slate-900">{identity.pathname ?? "—"}</dd>
            {onLeadTypeChange ? (
              <>
                <dt className="text-muted-foreground">Lead Type</dt>
                <dd>
                  <label className="sr-only" htmlFor={`lead-type-${item.id}`}>
                    Lead Type for {sourceFunnelDisplayName(item)}
                  </label>
                  <select
                    id={`lead-type-${item.id}`}
                    className="h-8 max-w-full rounded-md border border-input bg-background px-2 text-xs"
                    value={item.leadTypeKey ?? ""}
                    disabled={pending}
                    onChange={(event) => onLeadTypeChange(event.target.value || null)}
                  >
                    {LEAD_TYPE_OPTIONS.map((option) => (
                      <option key={option.key || "unset"} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  {item.leadTypeKey && isCampaignLeadTypeKey(item.leadTypeKey) ? (
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      Assigned niche: {campaignLeadTypeNiche(item.leadTypeKey).nicheLabel}
                    </p>
                  ) : null}
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">First lead</dt>
            <dd className="text-slate-900">{firstLead ?? SOURCE_FUNNEL_NO_LEAD_YET}</dd>
            <dt className="text-muted-foreground">Last lead</dt>
            <dd className="text-slate-900">{lastLead ?? SOURCE_FUNNEL_NO_LEAD_YET}</dd>
          </dl>
          {evidence.length > 0 ? (
            <div className="mt-1.5">
              <p className="text-xs text-muted-foreground">Match evidence</p>
              <ul className="mt-0.5 space-y-0.5">
                {evidence.map((entry) => (
                  <li key={entry.label} className="text-xs">
                    <span className="text-muted-foreground">{entry.label}: </span>
                    <span className="break-all font-mono text-slate-900">{entry.value}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {schedulingPanel && item.associationStatus === "confirmed" ? (
            <SourceFunnelSchedulingPanel sourceFunnelId={item.id} {...schedulingPanel} />
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1">
          {suggested && onConfirm ? (
            <Button type="button" size="sm" disabled={pending} onClick={onConfirm}>
              Confirm association
            </Button>
          ) : null}
          {!suggested && onRemove ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={onRemove}
            >
              Remove association
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
