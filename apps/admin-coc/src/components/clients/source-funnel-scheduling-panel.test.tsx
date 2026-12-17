import assert from "node:assert/strict";
import { render, screen } from "@testing-library/react";
import test from "node:test";

import type { FunnelOperatorSettingsAdminDto } from "@sa360/shared";

import { SourceFunnelSchedulingPanel } from "./source-funnel-scheduling-panel";

const SAMPLE: FunnelOperatorSettingsAdminDto = {
  contractVersion: "lal_funnel_operator_settings_v1",
  sourceFunnelId: "sf_test",
  revision: 2,
  configVersion: 0,
  draft: { schedulingUrl: "https://book.example/a", ctaEnabled: false, ctaLabel: null },
  published: { schedulingUrl: null, ctaEnabled: false, ctaLabel: null, publishedAt: null },
  preview: { schedulingHost: "book.example", schedulingPathPrefix: "/a" },
};

test("SourceFunnelSchedulingPanel shows preview host after load", async () => {
  render(
    <SourceFunnelSchedulingPanel
      sourceFunnelId="sf_test"
      loadAction={async () => ({ ok: true, settings: SAMPLE })}
      saveAction={async () => ({ ok: true, settings: SAMPLE })}
      publishAction={async () => ({ ok: true, settings: SAMPLE })}
      rollbackAction={async () => ({ ok: true, settings: SAMPLE })}
    />
  );
  assert.ok(await screen.findByTestId("scheduling-preview-host"));
});