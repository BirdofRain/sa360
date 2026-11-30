import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { NativeFunnelContent, NativeFunnelView } from "@sa360/shared";

import { NativeFunnelEditor } from "./native-funnel-editor.tsx";
import type { NativeFunnelResult } from "@/lib/native-funnels/api";

const SOURCE_FUNNEL_ID = "sf_native_1";

function funnelView(overrides: Partial<NativeFunnelView> = {}): NativeFunnelView {
  return {
    contractVersion: "native_funnel_v1",
    sourceFunnelId: SOURCE_FUNNEL_ID,
    nativeFunnelId: "nf_1",
    name: "Vet mortgage protection",
    slug: "vet-mortgage-protection",
    publicRoute: "/f/vet-mortgage-protection",
    templateKey: "lal_basic_lead_capture",
    lifecycle: "draft",
    revision: 3,
    draft: {
      headline: "Protect the mortgage",
      subheadline: "For veterans and their families",
      bodyCopy: ["No medical exam for most applicants."],
      ctaLabel: "Check eligibility",
    },
    draftUpdatedAt: "2026-11-30T12:00:00.000Z",
    publishedRevisionNumber: null,
    published: null,
    publishedAt: null,
    revisions: [
      {
        revisionNumber: 2,
        kind: "draft_save",
        note: "tightened the headline",
        actor: "ADMIN",
        createdAt: "2026-11-30T11:30:00.000Z",
        restoredFrom: null,
      },
      {
        revisionNumber: 1,
        kind: "draft_save",
        note: null,
        actor: "ADMIN",
        createdAt: "2026-11-30T11:00:00.000Z",
        restoredFrom: null,
      },
    ],
    leadDeliveryEnabled: false,
    publiclyAccessible: false,
    duplicatedFromSourceFunnelId: null,
    archivedAt: null,
    scheduling: {
      contractVersion: "lal_funnel_operator_settings_v1",
      sourceFunnelId: SOURCE_FUNNEL_ID,
      persistence: "delegated_to_b01",
      adminEndpoint: `/admin/v1/funnels/${SOURCE_FUNNEL_ID}/operator-settings`,
      storeAvailable: false,
    },
    attribution: {
      contractVersion: "native_funnel_v1",
      provider: "sa360_hosted",
      sourceFunnelId: SOURCE_FUNNEL_ID,
      sourceCampaignId: "sa360_funnel:vet-mortgage-protection",
      publicRoute: "/f/vet-mortgage-protection",
      countsAvailable: false,
    },
    ...overrides,
  };
}

function notCalled(label: string) {
  return async (): Promise<NativeFunnelResult> => {
    throw new Error(`${label} should not be called`);
  };
}

function renderEditor(
  overrides: Partial<Parameters<typeof NativeFunnelEditor>[0]> = {},
  initial: NativeFunnelView = funnelView()
) {
  return render(
    <NativeFunnelEditor
      initial={initial}
      saveDraft={notCalled("saveDraft")}
      publish={notCalled("publish")}
      rename={notCalled("rename")}
      restore={notCalled("restore")}
      archive={notCalled("archive")}
      reload={notCalled("reload")}
      {...overrides}
    />
  );
}

test("sends the revision it read and reloads the saved draft", async () => {
  const calls: { expectedRevision: number; content: NativeFunnelContent }[] = [];
  renderEditor({
    saveDraft: async (_id, input) => {
      calls.push({ expectedRevision: input.expectedRevision, content: input.content });
      return {
        ok: true,
        funnel: funnelView({
          revision: 4,
          draft: { ...input.content },
        }),
      };
    },
  });

  fireEvent.change(screen.getByLabelText("Headline"), {
    target: { value: "Protect the mortgage today" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

  await waitFor(() => assert.equal(calls.length, 1));
  assert.equal(calls[0]?.expectedRevision, 3);
  assert.equal(calls[0]?.content.headline, "Protect the mortgage today");
  await waitFor(() => assert.match(screen.getByTestId("native-funnel-status").textContent ?? "", /Draft saved/));
  assert.match(screen.getByText(/revision 4/).textContent ?? "", /revision 4/);
  cleanup();
});

test("a conflict keeps the operator's text and offers a reload", async () => {
  let reloads = 0;
  renderEditor({
    saveDraft: async () => ({
      ok: false,
      message: "This funnel changed since it was loaded.",
      code: "revision_mismatch",
      revision: 9,
    }),
    reload: async () => {
      reloads += 1;
      return { ok: true, funnel: funnelView({ revision: 9, draft: funnelView().draft }) };
    },
  });

  fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "My unsaved headline" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));

  await waitFor(() => assert.ok(screen.getByTestId("native-funnel-error")));
  assert.equal((screen.getByLabelText("Headline") as HTMLInputElement).value, "My unsaved headline");

  fireEvent.click(screen.getByRole("button", { name: "Reload the stored draft" }));
  await waitFor(() => assert.equal(reloads, 1));
  assert.equal(
    (screen.getByLabelText("Headline") as HTMLInputElement).value,
    "Protect the mortgage"
  );
  cleanup();
});

test("the preview follows unsaved edits and is marked as not published", () => {
  renderEditor();
  fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "Preview only copy" } });

  const desktop = screen.getByTestId("native-funnel-preview-desktop");
  const mobile = screen.getByTestId("native-funnel-preview-mobile");
  assert.match(desktop.textContent ?? "", /Preview only copy/);
  assert.match(mobile.textContent ?? "", /Preview only copy/);
  assert.match(desktop.textContent ?? "", /not published/i);
  cleanup();
});

test("publishing is blocked until the draft is saved", () => {
  renderEditor();
  assert.equal((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled, false);

  fireEvent.change(screen.getByLabelText("Headline"), { target: { value: "Unsaved" } });
  assert.equal((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled, true);
  cleanup();
});

test("restoring a revision asks for that revision number and the current token", async () => {
  const calls: { expectedRevision: number; revisionNumber: number }[] = [];
  renderEditor({
    restore: async (_id, input) => {
      calls.push({ expectedRevision: input.expectedRevision, revisionNumber: input.revisionNumber });
      return { ok: true, funnel: funnelView({ revision: 4 }) };
    },
  });

  const restoreButtons = screen.getAllByRole("button", { name: "Restore" });
  fireEvent.click(restoreButtons[1] as HTMLElement);
  await waitFor(() => assert.equal(calls.length, 1));
  assert.deepEqual(calls[0], { expectedRevision: 3, revisionNumber: 1 });
  cleanup();
});

test("an archived funnel is read-only and says so", () => {
  renderEditor({}, funnelView({ lifecycle: "archived", archivedAt: "2026-11-30T13:00:00.000Z" }));
  assert.ok(screen.getByTestId("native-funnel-archived"));
  assert.equal((screen.getByLabelText("Headline") as HTMLInputElement).disabled, true);
  assert.equal((screen.getByRole("button", { name: "Publish" }) as HTMLButtonElement).disabled, true);
  assert.equal((screen.getByRole("button", { name: "Archive" }) as HTMLButtonElement).disabled, true);
  cleanup();
});

test("scheduling stays delegated and attribution names this funnel only", () => {
  renderEditor();
  const scheduling = screen.getByTestId("native-funnel-scheduling");
  assert.match(scheduling.textContent ?? "", /lal_funnel_operator_settings_v1/);
  assert.match(scheduling.textContent ?? "", new RegExp(SOURCE_FUNNEL_ID));

  const attribution = screen.getByTestId("native-funnel-attribution");
  assert.match(attribution.textContent ?? "", new RegExp(SOURCE_FUNNEL_ID));
  assert.match(attribution.textContent ?? "", /sa360_funnel:vet-mortgage-protection/);
  cleanup();
});

test("renaming does not change the public route", async () => {
  const renames: string[] = [];
  renderEditor({
    rename: async (_id, input) => {
      renames.push(input.name);
      return { ok: true, funnel: funnelView({ name: input.name, revision: 4 }) };
    },
    saveDraft: async (_id, input) => ({
      ok: true,
      funnel: funnelView({ name: "Renamed funnel", revision: 5, draft: input.content }),
    }),
  });

  fireEvent.change(screen.getByLabelText("Funnel name"), { target: { value: "Renamed funnel" } });
  fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => assert.deepEqual(renames, ["Renamed funnel"]));
  assert.equal(screen.getByTestId("native-funnel-route").textContent, "/f/vet-mortgage-protection");
  cleanup();
});

test("the editor never offers a lead delivery control", () => {
  renderEditor();
  const buttons = screen.getAllByRole("button").map((button) => button.textContent ?? "");
  assert.equal(
    buttons.some((label) => /delivery|deliver|send lead/i.test(label)),
    false
  );
  assert.match(screen.getByText(/Lead delivery is off/).textContent ?? "", /Lead delivery is off/);
  cleanup();
});
