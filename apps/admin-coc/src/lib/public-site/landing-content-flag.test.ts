import assert from "node:assert/strict";
import test from "node:test";

import { cloneAgedVetLandingContent } from "@sa360/shared";

import { isLandingContentPublishedEnabled, publicLandingContent } from "./landing-content-flag.ts";

test("published landing copy stays off unless the flag is the exact string true", () => {
  const content = cloneAgedVetLandingContent();
  content.heroHeadline = "Stored headline";
  assert.equal(isLandingContentPublishedEnabled({}), false);
  assert.equal(isLandingContentPublishedEnabled({ SA360_LANDING_CONTENT_PUBLISHED_ENABLED: "yes" }), false);
  assert.equal(publicLandingContent({ enabled: false, content }), null);
  assert.equal(publicLandingContent({ enabled: true, content: { heroHeadline: "<script>" } }), null);
  const applied = publicLandingContent({ enabled: true, content });
  assert.equal(applied?.heroHeadline, "Stored headline");
  assert.equal(
    isLandingContentPublishedEnabled({ SA360_LANDING_CONTENT_PUBLISHED_ENABLED: " true " }),
    true
  );
});
