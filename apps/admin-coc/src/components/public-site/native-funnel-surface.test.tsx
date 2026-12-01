import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";

import { NativeFunnelSurface } from "./native-funnel-surface.tsx";

const CONTENT = {
  headline: "Protect the mortgage",
  subheadline: "For veterans and their families",
  bodyCopy: ["No medical exam for most applicants.", "Coverage decisions in minutes."],
  ctaLabel: "Check eligibility",
};

test("renders the published copy in order", () => {
  render(<NativeFunnelSurface content={CONTENT} templateKey="lal_basic_lead_capture" />);
  assert.equal(screen.getByRole("heading", { level: 1 }).textContent, "Protect the mortgage");
  assert.ok(screen.getByText("For veterans and their families"));
  assert.ok(screen.getByText("No medical exam for most applicants."));
  assert.ok(screen.getByText("Coverage decisions in minutes."));
  assert.equal(screen.getByTestId("native-funnel-cta").textContent, "Check eligibility");
  cleanup();
});

test("collects nothing: no form, no input, no submit", () => {
  const { container } = render(
    <NativeFunnelSurface content={CONTENT} templateKey="lal_scheduling_offer" />
  );
  assert.equal(container.querySelectorAll("form").length, 0);
  assert.equal(container.querySelectorAll("input, textarea, select").length, 0);
  assert.equal(container.querySelectorAll("button").length, 0);
  assert.match(screen.getByTestId("native-funnel-cta").tagName, /^P$/);
  cleanup();
});

test("the CTA carries no destination, so nothing can be clicked through", () => {
  const { container } = render(
    <NativeFunnelSurface content={CONTENT} templateKey="lal_scheduling_offer" />
  );
  assert.equal(container.querySelectorAll("a").length, 0);
  cleanup();
});

test("a preview is watermarked and the public render is not", () => {
  const preview = render(
    <NativeFunnelSurface
      content={CONTENT}
      templateKey="lal_basic_lead_capture"
      watermark="Draft preview — not published"
    />
  );
  assert.match(preview.container.textContent ?? "", /not published/);
  cleanup();

  const published = render(
    <NativeFunnelSurface content={CONTENT} templateKey="lal_basic_lead_capture" />
  );
  assert.equal(/not published/.test(published.container.textContent ?? ""), false);
  cleanup();
});

test("markup in copy is escaped as text rather than becoming an element", () => {
  const { container } = render(
    <NativeFunnelSurface
      content={{ ...CONTENT, bodyCopy: ["<b>bold</b>"] }}
      templateKey="lal_basic_lead_capture"
    />
  );
  assert.equal(container.querySelectorAll("b").length, 0);
  assert.ok(screen.getByText("<b>bold</b>"));
  cleanup();
});
