"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { WarningBanner } from "@/components/dashboard/warning-banner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { notificationSaveAttempt, recipientSaveKey } from "@/lib/notification-setup/attempt";
import {
  isRetryableNotificationError,
  normalizeNotificationRecipient,
  notificationErrorMessage,
  type GhlLeadSmsSnapshot,
  type NotificationErrorCode,
  type RecipientSnapshot,
} from "@/lib/notification-setup/model";

export type RecipientFormActions = {
  save: (input: {
    clientAccountId: string;
    requestId: string;
    expectedRevision: number;
    recipientEmail: string;
  }) => Promise<
    | { ok: true; recipient: RecipientSnapshot; replayed: boolean; refreshed: boolean }
    | { ok: false; error: NotificationErrorCode; recipient: RecipientSnapshot | null }
  >;
  reload: (
    clientAccountId: string
  ) => Promise<{ ok: true; recipient: RecipientSnapshot } | { ok: false; error: NotificationErrorCode }>;
};

function formatVerifiedAt(value: string | null): string | null {
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return `${parsed.toLocaleString("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  })} ET`;
}

function successMessage(
  previous: RecipientSnapshot,
  next: RecipientSnapshot,
  replayed: boolean,
  refreshed: boolean
): string {
  const changed = previous.recipientEmail !== next.recipientEmail;
  const preference = next.enabled
    ? "this client's notification preference is still on."
    : changed
      ? "the notification preference is off until it is turned on again in Team Workspace."
      : "the notification preference stays off until it is turned on in Team Workspace.";
  const saved = `Saved. The recipient is verified and ${preference}`;
  const scope = " Production delivery notifications stay unchanged, and this page does not send email.";
  const replay = replayed ? " This matched a save that was already stored." : "";
  const follow = refreshed
    ? ""
    : " The follow-up read did not load. The address shown is the one the save confirmed.";
  return `${saved}${scope}${replay}${follow}`;
}

function yesNo(value: boolean): string {
  return value ? "Yes" : "No";
}

function smsConsentLabel(sms: GhlLeadSmsSnapshot): string {
  if (sms.consentStatus === "recorded") {
    return `Recorded ${sms.requiredConsentVersion}${sms.consentRecordedAt ? ` ${formatVerifiedAt(sms.consentRecordedAt) ?? ""}` : ""}`.trim();
  }
  if (sms.consentStatus === "blocked_by_prior_consent") {
    return `Blocked by existing ${sms.consentVersion ?? "prior"} consent`;
  }
  return "Not recorded";
}

function smsSuppressionLabel(sms: GhlLeadSmsSnapshot): string {
  if (sms.suppression === "suppressed") {
    return `STOP suppressed${sms.suppressedAt ? ` ${formatVerifiedAt(sms.suppressedAt) ?? ""}` : ""}`.trim();
  }
  if (sms.suppression === "clear") return "Clear";
  return "Unknown";
}

function smsBlockerLabel(blocker: string): string {
  switch (blocker) {
    case "phone_missing":
      return "No mobile number is on file.";
    case "phone_not_verified":
      return "The phone number is not verified.";
    case "ghl_consent_not_recorded":
      return "GHL lead-text consent is not recorded.";
    case "prior_consent_retained":
      return "A prior SMS consent version is retained and cannot be overwritten here.";
    case "handset_not_proven":
      return "Handset ownership is not proven.";
    case "sms_preference_off":
      return "The SMS preference is off.";
    case "stop_suppressed":
      return "STOP suppression is active.";
    case "stop_state_unknown":
      return "STOP/suppression state is unknown.";
    default:
      return blocker.replaceAll("_", " ");
  }
}

export function NotificationRecipientForm({
  clientAccountId,
  recipient,
  actions,
}: {
  clientAccountId: string;
  recipient: RecipientSnapshot;
  actions: RecipientFormActions;
}) {
  const router = useRouter();
  const [confirmed, setConfirmed] = useState(recipient);
  const [email, setEmail] = useState(recipient.recipientEmail ?? "");
  const [phase, setPhase] = useState<"idle" | "saving" | "loading" | "saved" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<NotificationErrorCode | null>(null);
  const pendingRef = useRef(false);
  const attemptRef = useRef<{ key: string; requestId: string } | null>(null);
  const clientRef = useRef(clientAccountId);
  if (clientRef.current !== clientAccountId) {
    clientRef.current = clientAccountId;
    pendingRef.current = false;
    attemptRef.current = null;
    setConfirmed(recipient);
    setEmail(recipient.recipientEmail ?? "");
    setPhase("idle");
    setMessage(null);
    setErrorCode(null);
  }
  const verifiedLabel = formatVerifiedAt(confirmed.recipientEmailVerifiedAt);
  const saving = phase === "saving";
  const loading = phase === "loading";
  const busy = saving || loading;
  const retryable = errorCode !== null && isRetryableNotificationError(errorCode);
  const sms = confirmed.sms;

  async function commit(rawEmail: string) {
    if (pendingRef.current) return;
    const recipientEmail = normalizeNotificationRecipient(rawEmail);
    if (!recipientEmail) {
      setPhase("error");
      setErrorCode("invalid_recipient");
      setMessage(notificationErrorMessage("invalid_recipient"));
      return;
    }
    pendingRef.current = true;
    setPhase("saving");
    setMessage(null);
    const key = recipientSaveKey(clientAccountId, confirmed.revision, recipientEmail);
    const attempt = notificationSaveAttempt(attemptRef.current, key);
    attemptRef.current = attempt;
    const previous = confirmed;
    try {
      const result = await actions.save({
        clientAccountId,
        requestId: attempt.requestId,
        expectedRevision: confirmed.revision,
        recipientEmail,
      });
      if (result.ok) {
        attemptRef.current = null;
        setConfirmed(result.recipient);
        setEmail(result.recipient.recipientEmail ?? "");
        setPhase("saved");
        setErrorCode(null);
        setMessage(successMessage(previous, result.recipient, result.replayed, result.refreshed));
        router.refresh();
        return;
      }
      if (result.error === "revision_conflict" || result.error === "request_id_conflict") {
        attemptRef.current = null;
        if (result.recipient) {
          setConfirmed(result.recipient);
          setEmail(result.recipient.recipientEmail ?? "");
        }
      }
      setPhase("error");
      setErrorCode(result.error);
      setMessage(notificationErrorMessage(result.error));
    } catch {
      setPhase("error");
      setErrorCode("request_failed");
      setMessage(notificationErrorMessage("request_failed"));
    } finally {
      pendingRef.current = false;
    }
  }

  async function reload() {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPhase("loading");
    setMessage(null);
    try {
      const result = await actions.reload(clientAccountId);
      if (!result.ok) {
        setPhase("error");
        setErrorCode(result.error);
        setMessage(notificationErrorMessage(result.error));
        return;
      }
      attemptRef.current = null;
      setConfirmed(result.recipient);
      setEmail(result.recipient.recipientEmail ?? "");
      setPhase("idle");
      setErrorCode(null);
      setMessage("Showing the saved recipient.");
      router.refresh();
    } catch {
      setPhase("error");
      setErrorCode("request_failed");
      setMessage(notificationErrorMessage("request_failed"));
    } finally {
      pendingRef.current = false;
    }
  }

  return (
    <div className="space-y-4">
      <WarningBanner tone="warn" title="Changing the recipient turns notification off">
        Saving a different address turns this notification off until it is turned on again in Team Workspace.
        {confirmed.enabled ? " It is on for the saved recipient." : " It is off now."}
      </WarningBanner>
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="text-base font-semibold text-slate-950">Email notifications for accepted deliveries</h2>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
          <div>
            <dt className="text-xs font-medium text-slate-500">Address</dt>
            <dd className="mt-1 break-all text-slate-900">{confirmed.recipientEmail ?? "None saved"}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Verification</dt>
            <dd className="mt-1 text-slate-900">
              {confirmed.recipientVerified ? `Verified ${verifiedLabel ?? ""}`.trim() : "Not verified"}
            </dd>
          </div>
          <div>
            <dt className="text-xs font-medium text-slate-500">Preference</dt>
            <dd className="mt-1 text-slate-900">{confirmed.enabled ? "On" : "Off"}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-slate-600">
          Revision {confirmed.revision}. One address. This screen does not copy a portal sign-in address and does not
          send email.
        </p>
      </section>
      <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
        <h2 className="text-base font-semibold text-slate-950">Text notifications for new GHL leads</h2>
        <p className="mt-2 text-sm text-slate-700">
          The enrolled recipient gets a text after SA360 delivers a lead contact to this client&apos;s linked GoHighLevel
          location. This section shows recipient readiness only. It does not show or change production-wide sending
          switches, and opening this page never sends a text.
        </p>
        {sms ? (
          <>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <dt className="text-xs font-medium text-slate-500">Recipient</dt>
                <dd className="mt-1 font-mono text-slate-900">{sms.recipientPhoneMasked ?? "None on file"}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Verification</dt>
                <dd className="mt-1 text-slate-900">
                  {sms.phoneVerified ? `Verified ${formatVerifiedAt(sms.phoneVerifiedAt) ?? ""}`.trim() : "Not verified"}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">GHL consent</dt>
                <dd className="mt-1 text-slate-900">{smsConsentLabel(sms)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">SMS preference</dt>
                <dd className="mt-1 text-slate-900">{sms.smsEnabled ? "On" : "Off"}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">STOP / suppression</dt>
                <dd className="mt-1 text-slate-900">{smsSuppressionLabel(sms)}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-slate-500">Pending confirmation link</dt>
                <dd className="mt-1 text-slate-900">{yesNo(sms.linkOutstanding)}</dd>
              </div>
            </dl>
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
              <p className="font-medium text-slate-900">
                Recipient readiness: {sms.ready ? "Ready for a later approved GHL SMS test" : "Not ready"}
              </p>
              {sms.blockers.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-slate-700">
                  {sms.blockers.map((blocker) => (
                    <li key={blocker}>{smsBlockerLabel(blocker)}</li>
                  ))}
                </ul>
              ) : null}
              <p className="mt-2 text-xs text-slate-600">
                Required consent version: <span className="font-mono">{sms.requiredConsentVersion}</span>. Prior
                external-webhook SMS consent is preserved and reported as a blocker.
              </p>
            </div>
          </>
        ) : (
          <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm font-medium text-slate-900">
            SMS readiness unavailable.
          </div>
        )}
        <div className="mt-3">
          <Link
            href={`/team-workspace/${encodeURIComponent(clientAccountId)}?guide=delivery_notifications`}
            className="inline-flex min-h-8 items-center justify-center rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-800"
          >
            Start or continue SMS opt-in in Team Workspace
          </Link>
        </div>
      </section>
      <form
        noValidate
        className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 sm:p-5"
        onSubmit={(event) => {
          event.preventDefault();
          void commit(email);
        }}
      >
        <div className="space-y-2">
          <Label htmlFor="notification-recipient">Email address</Label>
          <Input
            id="notification-recipient"
            name="delivery-notification-recipient"
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            value={email}
            aria-invalid={errorCode === "invalid_recipient"}
            aria-describedby="notification-recipient-help"
            placeholder="name@example.com"
            disabled={busy}
            onChange={(event) => setEmail(event.target.value)}
          />
          <p id="notification-recipient-help" className="text-xs text-slate-600">
            Enter the one mailbox that should receive a notice after a successful delivery.
          </p>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <Button type="submit" disabled={busy}>
            {saving ? "Saving…" : "Save recipient"}
          </Button>
          {phase === "error" && retryable ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                void commit(email);
              }}
            >
              Retry save
            </Button>
          ) : null}
          {phase === "error" && errorCode ? (
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                void reload();
              }}
            >
              Reload saved recipient
            </Button>
          ) : null}
          <Link
            href={`/team-workspace/${encodeURIComponent(clientAccountId)}`}
            className="inline-flex h-8 items-center justify-center rounded-lg border border-slate-300 bg-white px-2.5 text-sm font-medium text-slate-800"
          >
            Open Team Workspace
          </Link>
        </div>
        <p className="text-sm text-slate-700" role="status" data-state={phase}>
          {saving ? "Saving…" : loading ? "Loading…" : message}
        </p>
      </form>
    </div>
  );
}
