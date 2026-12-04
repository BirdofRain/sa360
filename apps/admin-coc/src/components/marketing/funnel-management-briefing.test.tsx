import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import { FunnelManagementBriefing } from "./funnel-management-briefing.tsx";

test.afterEach(() => {
  cleanup();
});

test("sample duplicate stays a private draft in both preview frames", () => {
  render(<FunnelManagementBriefing />);
  assert.equal(screen.queryByTestId("funnel-preview-desktop"), null);
  fireEvent.click(screen.getByRole("button", { name: "Plan a sample duplicate" }));

  const desktop = screen.getByTestId("funnel-preview-desktop");
  const mobile = screen.getByTestId("funnel-preview-mobile");
  assert.match(desktop.textContent ?? "", /Veteran mortgage protection/);
  assert.match(mobile.textContent ?? "", /Veteran mortgage protection/);
  assert.match(screen.getByText(/Draft route go.example.com\/learn-copy/).textContent ?? "", /Public access is off/);
  assert.equal((document.body.textContent ?? "").includes("00000000-0000-4000-8000"), false);
});
