import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { cloneAgedVetLandingContent, LANDING_CONTENT_CONTRACT_VERSION, AGED_VET_LANDING_PAGE_KEY } from "@sa360/shared";

import type { LandingEditorDocument } from "@/lib/landing-content/document";

import { LandingContentEditor } from "./landing-content-editor.tsx";

function document(draft = cloneAgedVetLandingContent()): LandingEditorDocument {
  return {
    contractVersion: LANDING_CONTENT_CONTRACT_VERSION,
    pageKey: AGED_VET_LANDING_PAGE_KEY,
    generation: 3,
    draft,
    draftUpdatedAt: "2026-11-30T15:00:00.000Z",
    publishedRevision: 2,
    published: draft,
    revisions: [
      {
        revision: 2,
        publishedAt: "2026-11-30T15:00:00.000Z",
        publishedBy: "admin-session",
        note: "Morning copy",
        source: "publish",
        rolledBackFrom: null,
        content: draft,
      },
    ],
  };
}

test("editor protects unsaved changes, rejects markup, and switches preview width", async () => {
  let saves = 0;
  render(
    <LandingContentEditor
      initial={document()}
      saveDraft={async () => {
        saves += 1;
        return { ok: false, message: "should not save markup" };
      }}
      publish={async () => ({ ok: false, message: "no" })}
      rollback={async () => ({ ok: false, message: "no" })}
      reload={async () => ({ ok: true, document: document() })}
    />
  );

  assert.equal(screen.queryByRole("status", { name: "" })?.textContent ?? screen.queryByText("Unsaved changes"), null);
  const headline = screen.getAllByRole("textbox", { name: "Headline" })[0];
  assert.ok(headline);
  fireEvent.change(headline, { target: { value: "A headline for agents" } });
  assert.ok(screen.getByText("Unsaved changes"));
  assert.equal(screen.getByRole("button", { name: "Publish saved draft" }).hasAttribute("disabled"), true);

  const frame = screen.getByTitle("Landing page preview");
  assert.equal(frame.getAttribute("data-viewport"), "desktop");
  assert.equal(frame.getAttribute("style")?.includes("1120px"), true);
  assert.equal(frame.parentElement?.className.includes("overflow-x-auto"), true);
  assert.equal(frame.parentElement?.parentElement?.className.includes("min-w-0"), true);
  fireEvent.click(screen.getByRole("button", { name: "Mobile" }));
  assert.equal(screen.getByTitle("Landing page preview").getAttribute("data-viewport"), "mobile");
  assert.equal(screen.getByTitle("Landing page preview").getAttribute("style")?.includes("390px"), true);

  fireEvent.change(screen.getByRole("textbox", { name: "Subheading" }), {
    target: { value: "<script>alert(1)</script>" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  assert.equal(saves, 0);
  assert.ok(screen.getByRole("alert").textContent?.includes("HTML is not allowed"));
  assert.ok(screen.getByRole("button", { name: "Restore selected revision" }));
  cleanup();
});

test("a conflicting save asks the editor to load the latest draft", async () => {
  render(
    <LandingContentEditor
      initial={document()}
      saveDraft={async () => ({ ok: false, message: "Someone else saved this page.", conflict: true })}
      publish={async () => ({ ok: false, message: "no" })}
      rollback={async () => ({ ok: false, message: "no" })}
      reload={async () => ({ ok: true, document: document() })}
    />
  );
  fireEvent.change(screen.getAllByRole("textbox", { name: "Headline" })[0]!, {
    target: { value: "Updated headline" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  assert.ok(await screen.findByRole("button", { name: "Load the latest draft" }));
  cleanup();
});
