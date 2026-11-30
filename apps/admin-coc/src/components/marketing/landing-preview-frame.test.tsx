import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import { cloneAgedVetLandingContent } from "@sa360/shared";

import { LANDING_PREVIEW_STORAGE_KEY } from "@/lib/landing-content/preview-storage";

import { LandingPreviewFrame } from "./landing-preview-frame.tsx";

test("preview renders stored plain text and rejects markup", () => {
  const content = cloneAgedVetLandingContent();
  content.heroHeadline = "Preview headline";
  window.sessionStorage.setItem(LANDING_PREVIEW_STORAGE_KEY, JSON.stringify(content));
  const view = render(<LandingPreviewFrame />);
  assert.ok(screen.getByRole("heading", { name: "Preview headline" }));
  view.unmount();

  window.sessionStorage.setItem(
    LANDING_PREVIEW_STORAGE_KEY,
    JSON.stringify({ ...content, heroHeadline: "<img src=x onerror=alert(1)>" })
  );
  render(<LandingPreviewFrame />);
  assert.ok(screen.getByRole("alert").textContent?.includes("not plain text"));
  assert.ok(screen.getByRole("heading", { name: /Veteran leads, built for agents/i }));
  assert.equal(document.querySelector("img"), null);
  cleanup();
  window.sessionStorage.clear();
});
