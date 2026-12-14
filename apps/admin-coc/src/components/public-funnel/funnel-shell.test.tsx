import assert from "node:assert/strict";
import test from "node:test";

import { renderToStaticMarkup } from "react-dom/server";
import type { FunnelStepView } from "@sa360/shared/public-funnel-view";

import { viewFixture } from "../../lib/public-funnel/funnel-test-fixtures.ts";
import { brandInitials, safeColor } from "./funnel-theme.ts";
import { FunnelShell } from "./funnel-shell.tsx";
import { FunnelUnavailable } from "./funnel-unavailable.tsx";

const html = (view: FunnelStepView, notice?: string) =>
  renderToStaticMarkup(<FunnelShell view={view} segment="fex-poc" notice={notice} />);

const choiceView = (): FunnelStepView =>
  viewFixture({
    revision: 2,
    canGoBack: true,
    step: {
      key: "age_range",
      type: "single_choice",
      prompt: "What is your age range?",
      options: [
        { value: "50_59", label: "50 to 59" },
        { value: "60_69", label: "60 to 69" },
      ],
    },
  });

test("zip step: labelled numeric input, hidden bookkeeping fields, posts to the answer route", () => {
  const out = html(viewFixture());
  assert.match(out, /<form[^>]*action="\/funnel\/fex-poc\/answer"[^>]*method="post"/);
  assert.match(out, /<label for="funnel-zip"[^>]*>What is your ZIP code\?<\/label>/);
  assert.match(out, /inputMode="numeric"|inputmode="numeric"/i);
  assert.match(out, /autoComplete="postal-code"|autocomplete="postal-code"/i);
  assert.match(out, /name="stepKey" value="zip"/);
  assert.match(out, /name="revision" value="0"/);
  assert.match(out, /role="progressbar"[^>]*aria-valuenow="10"/);
  assert.equal(out.includes("<script"), false, "server-rendered markup needs no client script to work");
});

test("choice step: one submit button per option, back form shown only when allowed", () => {
  const out = html(choiceView());
  assert.equal((out.match(/name="value"/g) ?? []).length, 2);
  assert.match(out, /value="50_59"/);
  assert.match(out, /action="\/funnel\/fex-poc\/back"/);
  assert.match(out, /<legend[^>]*>What is your age range\?<\/legend>/);
  assert.equal(html(viewFixture()).includes("/back"), false);
});

test("choice step marks the visitor's own prior answer as pressed", () => {
  const view = choiceView();
  view.step!.prefill = { value: "60_69" };
  const out = html(view);
  assert.match(out, /value="60_69"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*value="60_69"/);
});

test("validation errors are announced and linked to the field", () => {
  const out = html(viewFixture({ errors: [{ field: "zip", message: "Enter a 5-digit ZIP code." }] }));
  assert.match(out, /role="alert"/);
  assert.match(out, /Enter a 5-digit ZIP code\./);
  assert.match(out, /aria-invalid="true"/);
  assert.match(out, /aria-describedby="[^"]*funnel-errors/);
});

test("contact step renders each field with a label, type, and autocomplete token", () => {
  const view = viewFixture({
    step: {
      key: "contact",
      type: "contact",
      prompt: "Where should we send your information?",
      fields: [
        { name: "firstName", label: "First name", inputMode: "text", autocomplete: "given-name", maxLength: 80, type: "text" },
        { name: "email", label: "Email", inputMode: "email", autocomplete: "email", maxLength: 254, type: "email" },
        { name: "phone", label: "Mobile phone", inputMode: "tel", autocomplete: "tel", maxLength: 20, type: "tel" },
      ],
      prefill: { firstName: "Pat" },
    },
    errors: [{ field: "email", message: "Enter a valid email address." }],
  });
  const out = html(view);
  for (const name of ["firstName", "email", "phone"]) {
    assert.match(out, new RegExp(`<label for="funnel-field-${name}"`));
    assert.match(out, new RegExp(`id="funnel-field-${name}"`));
  }
  assert.match(out, /type="email"/);
  assert.match(out, /type="tel"/);
  assert.match(out, /value="Pat"/);
  assert.match(out, /name="kind" value="contact"/);
  assert.match(out, /id="funnel-field-email-error"/);
});

test("consent step: unchecked by default, disclosure shown, hash and version posted, honeypot hidden from users", () => {
  const view = viewFixture({
    step: {
      key: "consent",
      type: "consent",
      prompt: "Review and confirm",
      consent: {
        disclosureText: "Synthetic disclosure text.",
        disclosureVersionKey: "poc-v1",
        disclosureTextHash: "abc123",
        submitButtonLabel: "Submit synthetic request",
      },
    },
  });
  const out = html(view);
  assert.match(out, /action="\/funnel\/fex-poc\/submit"/);
  assert.match(out, /Synthetic disclosure text\./);
  assert.match(out, /name="disclosureVersionKey" value="poc-v1"/);
  assert.match(out, /name="disclosureTextHash" value="abc123"/);
  assert.match(out, /type="checkbox"/);
  assert.equal(/type="checkbox"[^>]*checked/.test(out), false, "never pre-checked");
  assert.match(out, /Submit synthetic request/);
  assert.match(out, /aria-hidden="true"[^>]*>[\s\S]*name="website"/);
  assert.match(out, /tabindex="-1"|tabIndex="-1"/i);
});

test("completed and disqualified outcomes render without a form", () => {
  const completed = html(viewFixture({ status: "completed", step: undefined, outcome: { headline: "Thank you", body: "Synthetic only." } }));
  assert.match(completed, /data-outcome="completed"/);
  assert.match(completed, /Synthetic only\./);
  assert.equal(completed.includes("<form"), false);
  assert.equal(completed.includes("progressbar"), false);

  const dq = html(
    viewFixture({ status: "disqualified", step: undefined, outcome: { headline: "Not available", body: "Not offered in this area." } })
  );
  assert.match(dq, /data-outcome="disqualified"/);
  assert.equal(dq.includes("<form"), false);
});

test("a notice is rendered as a polite status message", () => {
  const out = html(viewFixture(), "Too many attempts. Please wait.");
  assert.match(out, /role="status"[^>]*>\s*Too many attempts\. Please wait\./);
});

test("brand colors reach style attributes only as plain hex values", () => {
  const view = viewFixture();
  view.brand.theme = { primaryColor: "red;background:url(//evil.example/x)", accentColor: "javascript:alert(1)" };
  const out = html(view);
  assert.equal(out.includes("evil.example"), false);
  assert.equal(out.includes("javascript:"), false);
  assert.match(out, /--funnel-primary:#1f4e79/i);
  assert.equal(safeColor("#ABCDEF", "#000000"), "#ABCDEF");
  assert.equal(safeColor("#abc", "#000000"), "#000000");
  assert.equal(safeColor(undefined, "#000000"), "#000000");
});

test("engine-provided text is escaped", () => {
  const view = viewFixture();
  view.presentation.headline = "<img src=x onerror=alert(1)>";
  const out = html(view);
  assert.equal(out.includes("<img src=x"), false);
  assert.match(out, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("footer exposes legal entity, privacy, terms, and the synthetic notice", () => {
  const out = html(viewFixture());
  assert.match(out, /Demo Senior Benefits \(synthetic\)/);
  assert.match(out, /href="\/funnel\/default\/legal\/privacy"/);
  assert.match(out, /Synthetic proof of concept/);
});

test("rendered markup never contains graph, rule, attribution, or commercial vocabulary", () => {
  const out = [html(viewFixture()), html(choiceView())].join("\n");
  for (const word of ["fbclid", "campaign_id", "adset", "syn_", "defaultNext", "disqualif", "buyer", "payout", "routing", "clientAccountId", "sa360_funnel"]) {
    assert.equal(out.toLowerCase().includes(word.toLowerCase()), false, word);
  }
});

test("helpers and the unavailable page", () => {
  assert.equal(brandInitials("Demo Senior Benefits"), "DS");
  assert.equal(brandInitials(""), "?");
  const out = renderToStaticMarkup(<FunnelUnavailable title="Cookies are required" body="Allow cookies." />);
  assert.match(out, /<h1[^>]*>Cookies are required<\/h1>/);
});
