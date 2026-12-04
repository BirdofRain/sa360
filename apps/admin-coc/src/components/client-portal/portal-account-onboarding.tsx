"use client";

import Link from "next/link";
import { useActionState, useCallback, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionPanel } from "@/components/dashboard/section-panel";
import {
  ACCOUNT_SETUP_NICHE_HELP,
  ACCOUNT_SETUP_NICHE_PLACEHOLDER,
  ACCOUNT_SETUP_PRODUCT_HELP,
  ACCOUNT_SETUP_PRODUCT_PLACEHOLDER,
  clientProfileFieldError,
  customerAccountErrorCopy,
  formatCommaSeparatedList,
  isPortalAccountSetupComplete,
  missingRequiredAccountFields,
  profilePayloadFromForm,
  type PortalAccountActionState,
  type PortalAccountFormAction,
  type PortalAccountProfile,
} from "@/lib/client-portal/account-profile";

function latestAccount(
  initial: PortalAccountProfile,
  saveState: PortalAccountActionState | undefined,
  completeState: PortalAccountActionState | undefined
): PortalAccountProfile {
  if (completeState?.ok && completeState.account) return completeState.account;
  if (saveState?.ok && saveState.account) return saveState.account;
  return completeState?.account ?? saveState?.account ?? initial;
}

const PLACEHOLDER_INPUT_CLASS =
  "min-h-10 placeholder:italic placeholder:text-slate-400";

export function PortalAccountOnboarding({
  initialAccount,
  readOnly = false,
  saveActionImpl,
  completeActionImpl,
  onSuccess,
}: {
  initialAccount: PortalAccountProfile;
  readOnly?: boolean;
  saveActionImpl: PortalAccountFormAction;
  completeActionImpl: PortalAccountFormAction;
  onSuccess?: (account: PortalAccountProfile) => void;
}) {
  const onSuccessRef = useRef(onSuccess);
  onSuccessRef.current = onSuccess;
  const completeImplRef = useRef(completeActionImpl);
  completeImplRef.current = completeActionImpl;
  const lastNotifiedSave = useRef<PortalAccountActionState | undefined>(undefined);
  const lastNotifiedComplete = useRef<PortalAccountActionState | undefined>(undefined);
  const [saveState, saveAction, savePending] = useActionState(saveActionImpl, undefined);
  const completeWithRequiredCheck = useCallback<PortalAccountFormAction>(
    async (prev, formData) => {
      const missing = missingRequiredAccountFields(profilePayloadFromForm(formData));
      if (missing.length > 0) {
        return {
          ok: false,
          error: customerAccountErrorCopy("PROFILE_INCOMPLETE", 400),
          missingFields: missing,
        };
      }
      return completeImplRef.current(prev, formData);
    },
    []
  );
  const [completeState, completeAction, completePending] = useActionState(
    completeWithRequiredCheck,
    undefined
  );
  useLayoutEffect(() => {
    if (!saveState?.ok || !saveState.account || lastNotifiedSave.current === saveState) return;
    lastNotifiedSave.current = saveState;
    onSuccessRef.current?.(saveState.account);
  }, [saveState]);
  useLayoutEffect(() => {
    if (!completeState?.ok || !completeState.account || lastNotifiedComplete.current === completeState) {
      return;
    }
    lastNotifiedComplete.current = completeState;
    onSuccessRef.current?.(completeState.account);
  }, [completeState]);
  const account = latestAccount(initialAccount, saveState, completeState);
  const complete = isPortalAccountSetupComplete(account);
  const pending = savePending || completePending;
  const missingFields = completeState?.missingFields ?? [];
  const formError = completeState?.ok === false ? completeState.error : saveState?.ok === false ? saveState.error : undefined;
  const saveSuccess = saveState?.ok && !complete;

  const [displayName, setDisplayName] = useState(account.clientDisplayName);
  const [greeting, setGreeting] = useState(account.portalDisplayName ?? "");
  const [niches, setNiches] = useState(formatCommaSeparatedList(account.primaryNicheKeys));
  const [products, setProducts] = useState(formatCommaSeparatedList(account.primaryProductTypes));

  const nameError = clientProfileFieldError("clientDisplayName", missingFields);
  const nicheError = clientProfileFieldError("primaryNicheKeys", missingFields);
  const productError = clientProfileFieldError("primaryProductTypes", missingFields);

  if (complete) {
    return (
      <section
        aria-labelledby="account-setup-complete-title"
        role="status"
        className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-5 sm:px-5"
      >
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-emerald-700" aria-hidden />
            <div>
              <h2
                id="account-setup-complete-title"
                className="text-lg font-semibold tracking-tight text-emerald-950"
              >
                Account setup complete
              </h2>
              <p className="mt-1 text-sm text-emerald-900">You’re ready to place an order.</p>
            </div>
          </div>
          {readOnly ? null : (
            <Link
              href="/portal/orders/new"
              className="inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-slate-900 px-4 text-sm font-medium text-white hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 sm:w-auto"
            >
              Place order
            </Link>
          )}
        </div>
      </section>
    );
  }

  return (
    <SectionPanel>
      <div className="space-y-4 p-4 sm:p-5">
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-3">
          <h2 className="text-lg font-semibold tracking-tight text-amber-950">
            Complete your account
          </h2>
          <p className="mt-1 text-sm text-amber-900">
            Add your business details and lead interests so we can treat this account as ready
            to order.
          </p>
          {readOnly ? (
            <p className="mt-2 text-sm text-amber-900">Team preview cannot save account changes.</p>
          ) : null}
        </div>

        <form className="grid gap-4" noValidate>
          <div className="grid gap-1.5">
            <Label htmlFor="clientDisplayName" className="text-slate-800">
              Account name <span className="font-normal text-slate-500">(required)</span>
            </Label>
            <Input
              id="clientDisplayName"
              name="clientDisplayName"
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              required
              aria-required="true"
              aria-invalid={nameError ? true : undefined}
              aria-describedby={nameError ? "clientDisplayName-error" : "clientDisplayName-help"}
              disabled={pending || readOnly}
              className="min-h-10"
              autoComplete="organization"
            />
            <p id="clientDisplayName-help" className="text-xs text-slate-500">
              The business name on your account.
            </p>
            {nameError ? (
              <p id="clientDisplayName-error" role="alert" className="text-xs text-red-700">
                {nameError}
              </p>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="portalDisplayName" className="text-slate-800">
              Greeting name <span className="font-normal text-slate-500">(optional)</span>
            </Label>
            <Input
              id="portalDisplayName"
              name="portalDisplayName"
              value={greeting}
              onChange={(event) => setGreeting(event.target.value)}
              disabled={pending || readOnly}
              className="min-h-10"
              autoComplete="nickname"
              aria-describedby="portalDisplayName-help"
            />
            <p id="portalDisplayName-help" className="text-xs text-slate-500">
              How we greet you in the portal, if different from your account name.
            </p>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="primaryNicheKeys" className="text-slate-800">
              Lead focus <span className="font-normal text-slate-500">(required)</span>
            </Label>
            <Input
              id="primaryNicheKeys"
              name="primaryNicheKeys"
              value={niches}
              onChange={(event) => setNiches(event.target.value)}
              required
              aria-required="true"
              aria-invalid={nicheError ? true : undefined}
              aria-describedby={nicheError ? "primaryNicheKeys-error" : "primaryNicheKeys-help"}
              disabled={pending || readOnly}
              className={PLACEHOLDER_INPUT_CLASS}
              placeholder={ACCOUNT_SETUP_NICHE_PLACEHOLDER}
              autoComplete="off"
            />
            <p id="primaryNicheKeys-help" className="text-xs text-slate-500">
              {ACCOUNT_SETUP_NICHE_HELP}
            </p>
            {nicheError ? (
              <p id="primaryNicheKeys-error" role="alert" className="text-xs text-red-700">
                {nicheError}
              </p>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="primaryProductTypes" className="text-slate-800">
              Product types <span className="font-normal text-slate-500">(required)</span>
            </Label>
            <Input
              id="primaryProductTypes"
              name="primaryProductTypes"
              value={products}
              onChange={(event) => setProducts(event.target.value)}
              required
              aria-required="true"
              aria-invalid={productError ? true : undefined}
              aria-describedby={
                productError ? "primaryProductTypes-error" : "primaryProductTypes-help"
              }
              disabled={pending || readOnly}
              className={PLACEHOLDER_INPUT_CLASS}
              placeholder={ACCOUNT_SETUP_PRODUCT_PLACEHOLDER}
              autoComplete="off"
            />
            <p id="primaryProductTypes-help" className="text-xs text-slate-500">
              {ACCOUNT_SETUP_PRODUCT_HELP}
            </p>
            {productError ? (
              <p id="primaryProductTypes-error" role="alert" className="text-xs text-red-700">
                {productError}
              </p>
            ) : null}
          </div>

          {formError ? (
            <p
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
            >
              {formError}
            </p>
          ) : null}
          {saveSuccess ? (
            <p
              role="status"
              className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700"
            >
              Progress saved. Finish setup when the required fields are complete.
            </p>
          ) : null}

          <div className="flex flex-col gap-2 sm:flex-row">
            <Button
              type="submit"
              formAction={completeAction}
              disabled={pending || readOnly}
              size="lg"
              className="min-h-10 w-full sm:w-auto"
            >
              {completePending ? "Finishing setup…" : "Finish account setup"}
            </Button>
            <Button
              type="submit"
              formAction={saveAction}
              variant="outline"
              disabled={pending || readOnly}
              size="lg"
              className="min-h-10 w-full sm:w-auto"
            >
              {savePending ? "Saving…" : "Save progress"}
            </Button>
          </div>
        </form>
      </div>
    </SectionPanel>
  );
}
