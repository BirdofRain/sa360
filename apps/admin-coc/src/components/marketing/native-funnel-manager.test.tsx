import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { NativeFunnelView } from "@sa360/shared";

import { NativeFunnelManager } from "./native-funnel-manager.tsx";
import type { NativeFunnelResult } from "@/lib/native-funnels/api";

function funnelView(overrides: Partial<NativeFunnelView> = {}): NativeFunnelView {
  const sourceFunnelId = overrides.sourceFunnelId ?? "sf_native_1";
  const slug = overrides.slug ?? "vet-mortgage-protection";
  return {
    contractVersion: "native_funnel_v1",
    sourceFunnelId,
    nativeFunnelId: `nf_${sourceFunnelId}`,
    name: "Vet mortgage protection",
    slug,
    publicRoute: `/f/${slug}`,
    templateKey: "lal_basic_lead_capture",
    lifecycle: "draft",
    revision: 1,
    draft: {
      headline: "Protect the mortgage",
      subheadline: "",
      bodyCopy: [],
      ctaLabel: "Check eligibility",
    },
    draftUpdatedAt: null,
    publishedRevisionNumber: null,
    published: null,
    publishedAt: null,
    revisions: [],
    leadDeliveryEnabled: false,
    publiclyAccessible: false,
    duplicatedFromSourceFunnelId: null,
    archivedAt: null,
    scheduling: {
      contractVersion: "lal_funnel_operator_settings_v1",
      sourceFunnelId,
      persistence: "delegated_to_b01",
      adminEndpoint: `/admin/v1/funnels/${sourceFunnelId}/operator-settings`,
      storeAvailable: false,
    },
    attribution: {
      contractVersion: "native_funnel_v1",
      provider: "sa360_hosted",
      sourceFunnelId,
      sourceCampaignId: `sa360_funnel:${slug}`,
      publicRoute: `/f/${slug}`,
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

function renderManager(overrides: Partial<Parameters<typeof NativeFunnelManager>[0]> = {}) {
  return render(
    <NativeFunnelManager
      initial={[funnelView()]}
      create={notCalled("create")}
      duplicate={notCalled("duplicate")}
      reload={async () => ({ ok: true, funnels: [funnelView()] })}
      {...overrides}
    />
  );
}

test("previews the public route for a legal slug and refuses an illegal one", () => {
  renderManager();
  const slug = screen.getByLabelText("Public route");

  fireEvent.change(slug, { target: { value: "Vet Mortgage" } });
  assert.equal(screen.queryByText("Serves /f/vet mortgage"), null);
  assert.equal((screen.getByRole("button", { name: "Create draft" }) as HTMLButtonElement).disabled, true);

  fireEvent.change(slug, { target: { value: "get-started" } });
  assert.equal((screen.getByRole("button", { name: "Create draft" }) as HTMLButtonElement).disabled, true);

  fireEvent.change(slug, { target: { value: "vet-term-life" } });
  assert.ok(screen.getByText("Serves /f/vet-term-life"));
  cleanup();
});

test("a create needs a name as well as a route", () => {
  renderManager();
  fireEvent.change(screen.getByLabelText("Public route"), { target: { value: "vet-term-life" } });
  assert.equal((screen.getByRole("button", { name: "Create draft" }) as HTMLButtonElement).disabled, true);
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Vet term life" } });
  assert.equal((screen.getByRole("button", { name: "Create draft" }) as HTMLButtonElement).disabled, false);
  cleanup();
});

test("a created funnel is reported as an unpublished draft", async () => {
  renderManager({
    create: async (input) => ({
      ok: true,
      funnel: funnelView({ sourceFunnelId: "sf_native_2", slug: input.slug, name: input.name }),
    }),
  });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Vet term life" } });
  fireEvent.change(screen.getByLabelText("Public route"), { target: { value: "vet-term-life" } });
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));

  await waitFor(() =>
    assert.match(
      screen.getByTestId("native-funnel-manager-status").textContent ?? "",
      /\/f\/vet-term-life.*unpublished draft/
    )
  );
  cleanup();
});

test("a duplicate asks the API for the route and reports the isolation guarantees", async () => {
  const calls: unknown[] = [];
  renderManager({
    duplicate: async (sourceFunnelId, input) => {
      calls.push({ sourceFunnelId, input });
      return {
        ok: true,
        funnel: funnelView({
          sourceFunnelId: "sf_native_copy",
          slug: "vet-mortgage-protection-2",
          duplicatedFromSourceFunnelId: "sf_native_1",
        }),
      };
    },
  });

  fireEvent.click(screen.getByRole("button", { name: "Duplicate" }));
  await waitFor(() => assert.equal(calls.length, 1));
  assert.deepEqual(calls[0], { sourceFunnelId: "sf_native_1", input: undefined });

  const status = screen.getByTestId("native-funnel-manager-status").textContent ?? "";
  assert.match(status, /\/f\/vet-mortgage-protection-2/);
  assert.match(status, /unpublished/);
  assert.match(status, /own identity/);
  assert.match(status, /lead delivery is off/);
  cleanup();
});

test("a route collision is surfaced without losing the form", async () => {
  renderManager({
    create: async () => ({ ok: false, message: "That public route is already in use.", code: "slug_taken" }),
  });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Vet term life" } });
  fireEvent.change(screen.getByLabelText("Public route"), { target: { value: "vet-mortgage-protection" } });
  fireEvent.click(screen.getByRole("button", { name: "Create draft" }));

  await waitFor(() =>
    assert.match(screen.getByTestId("native-funnel-manager-error").textContent ?? "", /already in use/)
  );
  assert.equal((screen.getByLabelText("Name") as HTMLInputElement).value, "Vet term life");
  cleanup();
});

test("archived funnels are hidden until asked for, and cannot be duplicated", async () => {
  renderManager({
    initial: [funnelView(), funnelView({ sourceFunnelId: "sf_native_old", slug: "old-funnel", lifecycle: "archived" })],
  });
  const archivedRow = screen.getByText("/f/old-funnel").closest("li") as HTMLElement;
  const duplicate = Array.from(archivedRow.querySelectorAll("button")).find(
    (button) => button.textContent === "Duplicate"
  ) as HTMLButtonElement;
  assert.equal(duplicate.disabled, true);
  cleanup();
});

test("the list never offers a publish or a delivery switch", () => {
  renderManager();
  const labels = screen.getAllByRole("button").map((button) => button.textContent ?? "");
  assert.equal(labels.some((label) => /publish|delivery|deliver/i.test(label)), false);
  assert.match(screen.getByText(/never publishes by itself/).textContent ?? "", /lead delivery/);
  cleanup();
});

test("the empty state explains that a new funnel starts unpublished", () => {
  renderManager({ initial: [] });
  assert.match(screen.getByTestId("native-funnel-empty").textContent ?? "", /unpublished draft/);
  cleanup();
});
