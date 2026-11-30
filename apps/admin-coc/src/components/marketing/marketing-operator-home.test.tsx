import assert from "node:assert/strict";
import test from "node:test";
import { cleanup, render, screen } from "@testing-library/react";
import React from "react";

import { MarketingOperatorHome } from "./marketing-operator-home.tsx";

test.afterEach(() => {
  cleanup();
});

test("the marketing home lists allowed work and keeps publish off", () => {
  render(<MarketingOperatorHome publishEnabled={false} />);
  assert.equal(screen.getByText("View authorized marketing funnels").textContent?.length > 0, true);
  assert.equal(screen.getByText("Edit scheduling URLs").textContent?.includes("scheduling"), true);
  assert.equal(screen.getByText("Client lead exports").textContent, "Client lead exports");
  assert.equal(screen.getByText("Admin C.O.C.").textContent, "Admin C.O.C.");
  assert.equal(screen.getByTestId("marketing-publish-state").textContent, "Publish is off.");
  assert.equal(screen.queryByText(/@/), null);
});

test("the marketing home says when publish is enabled", () => {
  render(<MarketingOperatorHome publishEnabled={true} />);
  assert.equal(screen.getByTestId("marketing-publish-state").textContent, "Publish is enabled.");
});
