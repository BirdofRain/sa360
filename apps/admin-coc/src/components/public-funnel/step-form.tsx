import type { ReactNode } from "react";
import type { FunnelStepView, FunnelStepViewStep } from "@sa360/shared/public-funnel-view";

const inputClass =
  "block min-h-11 w-full rounded-md border border-slate-300 bg-white px-3 text-base text-slate-900 placeholder:text-slate-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--funnel-primary)] aria-[invalid=true]:border-red-600";
const primaryButton =
  "min-h-12 w-full rounded-md px-4 text-base font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--funnel-primary)]";

type Props = { view: FunnelStepView; step: FunnelStepViewStep; segment: string };

function ErrorSummary({ view }: { view: FunnelStepView }): ReactNode {
  if (!view.errors || view.errors.length === 0) return null;
  return (
    <div role="alert" id="funnel-errors" className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      <ul className="space-y-1">
        {view.errors.map((error, index) => (
          <li key={`${error.field}-${index}`}>{error.message}</li>
        ))}
      </ul>
    </div>
  );
}

function fieldError(view: FunnelStepView, name: string): string | undefined {
  return view.errors?.find((error) => error.field === name)?.message;
}

function Hidden({ view, step, kind }: { view: FunnelStepView; step: FunnelStepViewStep; kind: string }): ReactNode {
  return (
    <>
      <input type="hidden" name="stepKey" value={step.key} />
      <input type="hidden" name="revision" value={view.revision} />
      <input type="hidden" name="kind" value={kind} />
    </>
  );
}

export function StepForm({ view, step, segment }: Props): ReactNode {
  const action = `/funnel/${segment}/answer`;
  const prefill = step.prefill ?? {};

  switch (step.type) {
    case "zip": {
      const error = fieldError(view, step.key);
      return (
        <form method="post" action={action} noValidate>
          <ErrorSummary view={view} />
          <Hidden view={view} step={step} kind="value" />
          <label htmlFor="funnel-zip" className="block text-lg font-semibold text-slate-900">
            {step.prompt}
          </label>
          {step.helpText ? (
            <p id="funnel-zip-help" className="mt-1 text-sm text-slate-600">
              {step.helpText}
            </p>
          ) : null}
          <input
            id="funnel-zip"
            name="value"
            type="text"
            inputMode="numeric"
            autoComplete="postal-code"
            maxLength={10}
            pattern="[0-9]{5}(-[0-9]{4})?"
            placeholder="12345"
            defaultValue={prefill.zip ?? ""}
            aria-invalid={error ? true : undefined}
            aria-describedby={[step.helpText ? "funnel-zip-help" : "", error ? "funnel-errors" : ""].filter(Boolean).join(" ") || undefined}
            className={`${inputClass} mt-3`}
            required
          />
          <button type="submit" className={`${primaryButton} mt-4`} style={{ backgroundColor: "var(--funnel-primary)" }}>
            Continue
          </button>
        </form>
      );
    }

    case "single_choice":
      return (
        <form method="post" action={action}>
          <ErrorSummary view={view} />
          <Hidden view={view} step={step} kind="value" />
          <fieldset>
            <legend className="text-lg font-semibold text-slate-900">{step.prompt}</legend>
            {step.helpText ? <p className="mt-1 text-sm text-slate-600">{step.helpText}</p> : null}
            <div className="mt-3 grid gap-2">
              {(step.options ?? []).map((option) => {
                const selected = prefill.value === option.value;
                return (
                  <button
                    key={option.value}
                    type="submit"
                    name="value"
                    value={option.value}
                    aria-pressed={selected}
                    className={`min-h-12 w-full rounded-md border px-4 text-left text-base font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--funnel-primary)] ${
                      selected
                        ? "border-[var(--funnel-primary)] bg-slate-100 text-slate-900"
                        : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
                    }`}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </fieldset>
        </form>
      );

    case "contact":
      return (
        <form method="post" action={action} noValidate>
          <ErrorSummary view={view} />
          <Hidden view={view} step={step} kind="contact" />
          <h2 className="text-lg font-semibold text-slate-900">{step.prompt}</h2>
          {step.helpText ? <p className="mt-1 text-sm text-slate-600">{step.helpText}</p> : null}
          <div className="mt-3 grid gap-3">
            {(step.fields ?? []).map((field) => {
              const error = fieldError(view, field.name);
              const id = `funnel-field-${field.name}`;
              return (
                <div key={field.name}>
                  <label htmlFor={id} className="block text-sm font-medium text-slate-800">
                    {field.label}
                  </label>
                  <input
                    id={id}
                    name={field.name}
                    type={field.type}
                    inputMode={field.inputMode as "text" | "email" | "tel" | "numeric"}
                    autoComplete={field.autocomplete}
                    maxLength={field.maxLength}
                    defaultValue={prefill[field.name] ?? ""}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-error` : undefined}
                    className={`${inputClass} mt-1`}
                    required
                  />
                  {error ? (
                    <p id={`${id}-error`} className="mt-1 text-sm text-red-700">
                      {error}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
          <button type="submit" className={`${primaryButton} mt-4`} style={{ backgroundColor: "var(--funnel-primary)" }}>
            Continue
          </button>
        </form>
      );

    case "consent": {
      const consent = step.consent;
      if (!consent) return null;
      const consentError = fieldError(view, "consent");
      return (
        <form method="post" action={`/funnel/${segment}/submit`} noValidate>
          <ErrorSummary view={view} />
          <input type="hidden" name="stepKey" value={step.key} />
          <input type="hidden" name="revision" value={view.revision} />
          <input type="hidden" name="disclosureVersionKey" value={consent.disclosureVersionKey} />
          <input type="hidden" name="disclosureTextHash" value={consent.disclosureTextHash} />
          <h2 className="text-lg font-semibold text-slate-900">{step.prompt}</h2>
          {step.helpText ? <p className="mt-1 text-sm text-slate-600">{step.helpText}</p> : null}
          <div
            id="funnel-disclosure"
            className="mt-3 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed text-slate-700"
          >
            {consent.disclosureText}
          </div>
          <div className="mt-4 flex items-start gap-3">
            <input
              id="funnel-accepted"
              name="accepted"
              type="checkbox"
              aria-describedby="funnel-disclosure"
              aria-invalid={consentError ? true : undefined}
              className="mt-1 h-5 w-5 shrink-0"
            />
            <label htmlFor="funnel-accepted" className="text-sm text-slate-800">
              I have read and agree to the disclosure above.
            </label>
          </div>
          <div aria-hidden="true" style={{ position: "absolute", left: "-10000px", width: 1, height: 1, overflow: "hidden" }}>
            <label htmlFor="funnel-website">Leave this field empty</label>
            <input id="funnel-website" name="website" type="text" tabIndex={-1} autoComplete="off" />
          </div>
          <button type="submit" className={`${primaryButton} mt-4`} style={{ backgroundColor: "var(--funnel-primary)" }}>
            {consent.submitButtonLabel}
          </button>
        </form>
      );
    }
  }
}
