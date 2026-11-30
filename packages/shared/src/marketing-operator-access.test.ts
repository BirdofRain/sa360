import assert from "node:assert/strict";
import test from "node:test";

import {
  MARKETING_OPERATOR_CAPABILITIES,
  MARKETING_OPERATOR_CONTRACT_VERSION,
  MARKETING_OPERATOR_COORDINATED_CONTRACTS,
  MARKETING_OPERATOR_DENIED,
  MARKETING_OPERATOR_PERMISSION,
  isMarketingOperatorDocumentPath,
  marketingOperatorApiAllowed,
  marketingOperatorPublishEnabled,
} from "./marketing-operator-access.ts";

const FUNNEL = "c123456789012345678901234";

test("marketing operator contract names the permission B04 recommended", () => {
  assert.equal(MARKETING_OPERATOR_CONTRACT_VERSION, "marketing_operator_access_v1");
  assert.equal(MARKETING_OPERATOR_PERMISSION, "marketing_operator");
  assert.equal(MARKETING_OPERATOR_COORDINATED_CONTRACTS.funnelManagement, "funnel_management_v1");
  assert.equal(MARKETING_OPERATOR_COORDINATED_CONTRACTS.funnelOperatorSettings, "lal_funnel_operator_settings_v1");
  assert.equal(MARKETING_OPERATOR_COORDINATED_CONTRACTS.landingContent, "landing_content_v1");
  assert.equal(MARKETING_OPERATOR_COORDINATED_CONTRACTS.landingPageKey, "aged-vet-leads");
  assert.equal(MARKETING_OPERATOR_CAPABILITIES.includes("publish" as never), false);
  assert.ok(MARKETING_OPERATOR_DENIED.includes("admin_coc"));
  assert.ok(MARKETING_OPERATOR_DENIED.includes("delivery_activation"));
});

test("publish stays off unless the flag is exactly true", () => {
  assert.equal(marketingOperatorPublishEnabled({}), false);
  assert.equal(marketingOperatorPublishEnabled({ SA360_MARKETING_OPERATOR_PUBLISH_ENABLED: "false" }), false);
  assert.equal(marketingOperatorPublishEnabled({ SA360_MARKETING_OPERATOR_PUBLISH_ENABLED: "TRUE" }), false);
  assert.equal(marketingOperatorPublishEnabled({ SA360_MARKETING_OPERATOR_PUBLISH_ENABLED: "true" }), true);
});

test("document scope is the marketing tree and not the public site or admin home", () => {
  assert.equal(isMarketingOperatorDocumentPath("/marketing"), true);
  assert.equal(isMarketingOperatorDocumentPath("/marketing/funnels"), true);
  assert.equal(isMarketingOperatorDocumentPath("/marketing/landing"), true);
  assert.equal(isMarketingOperatorDocumentPath("/marketing/landing-preview"), true);
  assert.equal(isMarketingOperatorDocumentPath("/get-started"), false);
  assert.equal(isMarketingOperatorDocumentPath("/"), false);
  assert.equal(isMarketingOperatorDocumentPath("/clients"), false);
  assert.equal(isMarketingOperatorDocumentPath("/team-workspace"), false);
  assert.equal(isMarketingOperatorDocumentPath("/marketing-admin"), false);
});

test("API allowlist covers coordinated marketing reads and drafts and refuses admin surfaces", () => {
  const closed = { publishEnabled: false };
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/marketing/access", closed), true);
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/funnel-management/catalog", closed), true);
  assert.equal(marketingOperatorApiAllowed("POST", "/admin/v1/funnel-management/duplication-plan", closed), true);
  assert.equal(
    marketingOperatorApiAllowed("GET", "/admin/v1/marketing/landing-pages/aged-vet-leads", closed),
    true
  );
  assert.equal(
    marketingOperatorApiAllowed("PUT", "/admin/v1/marketing/landing-pages/aged-vet-leads/draft", closed),
    true
  );
  assert.equal(
    marketingOperatorApiAllowed("GET", `/admin/v1/source-funnels/${FUNNEL}/operator-settings`, closed),
    true
  );
  assert.equal(
    marketingOperatorApiAllowed("PUT", `/admin/v1/source-funnels/${FUNNEL}/operator-settings`, closed),
    true
  );

  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/clients", closed), false);
  assert.equal(marketingOperatorApiAllowed("GET", `/admin/v1/clients/${FUNNEL}`, closed), false);
  assert.equal(marketingOperatorApiAllowed("POST", `/admin/v1/source-funnels/${FUNNEL}/confirm`, closed), false);
  assert.equal(marketingOperatorApiAllowed("POST", `/admin/v1/source-funnels/${FUNNEL}/reassign`, closed), false);
  assert.equal(marketingOperatorApiAllowed("DELETE", `/admin/v1/source-funnels/${FUNNEL}/association`, closed), false);
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/coc/summary-metrics", closed), false);
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/runtime-settings", closed), false);
  assert.equal(marketingOperatorApiAllowed("POST", "/admin/v1/routing/rules", closed), false);
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/marketing/access/../clients", closed), false);
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/marketing/access?export=leads", closed), true);
  assert.equal(marketingOperatorApiAllowed("GET", "/admin/v1/source-funnels/sf_test/operator-settings", closed), false);
  assert.equal(
    marketingOperatorApiAllowed("GET", "/admin/v1/marketing/landing-pages/other-page", closed),
    false
  );
});

test("publish and rollback require the separate flag", () => {
  const publish = "/admin/v1/marketing/landing-pages/aged-vet-leads/publish";
  const rollback = `/admin/v1/source-funnels/${FUNNEL}/operator-settings/rollback`;
  assert.equal(marketingOperatorApiAllowed("POST", publish, { publishEnabled: false }), false);
  assert.equal(marketingOperatorApiAllowed("POST", rollback, { publishEnabled: false }), false);
  assert.equal(marketingOperatorApiAllowed("POST", publish, { publishEnabled: true }), true);
  assert.equal(marketingOperatorApiAllowed("POST", rollback, { publishEnabled: true }), true);
  assert.equal(
    marketingOperatorApiAllowed("PUT", "/admin/v1/marketing/landing-pages/aged-vet-leads/draft", {
      publishEnabled: false,
    }),
    true
  );
});
