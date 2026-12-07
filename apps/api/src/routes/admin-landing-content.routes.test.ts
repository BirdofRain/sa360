import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import Fastify, { type FastifyInstance } from "fastify";

import { AGED_VET_LANDING_DEFAULTS, cloneAgedVetLandingContent, LANDING_CONTENT_REVISION_CAP } from "@sa360/shared";

import { adminLandingContentRoutes } from "./admin-landing-content.js";
import { adminRuntimeSettingsRoutes } from "./admin-runtime-settings.js";
import {
  __clearInMemoryAdminRuntimeSettingStoreForTests,
  __resetAdminRuntimeSettingStoreForTests,
  __useInMemoryAdminRuntimeSettingStoreForTests,
} from "../repositories/admin-runtime-setting.repository.js";

const HEADER = "x-sa360-admin-key";
const ADMIN_KEY = "admin-secret";
const PAGE = "/admin/v1/marketing/landing-pages/aged-vet-leads";

let previousAdminKey: string | undefined;

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  await app.register(adminLandingContentRoutes, { prefix: "/admin/v1" });
  await app.register(adminRuntimeSettingsRoutes, { prefix: "/admin/v1" });
  return app;
}

function authHeaders(extra: Record<string, string> = {}) {
  return { [HEADER]: ADMIN_KEY, ...extra };
}

beforeEach(() => {
  __useInMemoryAdminRuntimeSettingStoreForTests();
  previousAdminKey = process.env.ADMIN_API_KEY;
  process.env.ADMIN_API_KEY = ADMIN_KEY;
});

afterEach(() => {
  __clearInMemoryAdminRuntimeSettingStoreForTests();
  __resetAdminRuntimeSettingStoreForTests();
  if (previousAdminKey === undefined) delete process.env.ADMIN_API_KEY;
  else process.env.ADMIN_API_KEY = previousAdminKey;
});

test("landing content routes reject missing, wrong, portal, and workspace credentials", async () => {
  const app = await buildApp();
  const missing = await app.inject({ method: "GET", url: PAGE });
  assert.equal(missing.statusCode, 401);

  const wrong = await app.inject({ method: "GET", url: PAGE, headers: { [HEADER]: "nope" } });
  assert.equal(wrong.statusCode, 401);

  const portal = await app.inject({
    method: "PUT",
    url: `${PAGE}/draft`,
    headers: authHeaders({ "x-sa360-client-portal-key": "portal" }),
    payload: { expectedGeneration: 0, content: cloneAgedVetLandingContent() },
  });
  assert.equal(portal.statusCode, 403);

  const workspace = await app.inject({
    method: "POST",
    url: `${PAGE}/publish`,
    headers: { "x-sa360-workspace-key": "workspace", [HEADER]: ADMIN_KEY },
    payload: { expectedGeneration: 0 },
  });
  assert.equal(workspace.statusCode, 403);

  const published = await app.inject({ method: "GET", url: `${PAGE}/published` });
  assert.equal(published.statusCode, 401);
  await app.close();
});

test("draft, publish, conflict, and rollback stay off the runtime-setting allowlist", async () => {
  const app = await buildApp();
  const draft = cloneAgedVetLandingContent();
  draft.heroHeadline = "Veteran leads for agents who pick up the phone.";
  draft.heroPrimaryCtaLabel = "Start a request";

  const saved = await app.inject({
    method: "PUT",
    url: `${PAGE}/draft`,
    headers: authHeaders(),
    payload: { expectedGeneration: 0, content: draft },
  });
  assert.equal(saved.statusCode, 200);
  const savedBody = saved.json() as { generation: number; draft: { heroHeadline: string }; published: unknown };
  assert.equal(savedBody.generation, 1);
  assert.equal(savedBody.draft.heroHeadline, draft.heroHeadline);
  assert.equal(savedBody.published, null);

  const stale = await app.inject({
    method: "PUT",
    url: `${PAGE}/draft`,
    headers: authHeaders(),
    payload: { expectedGeneration: 0, content: draft },
  });
  assert.equal(stale.statusCode, 409);
  assert.equal(stale.json().error, "conflict");

  const xss = await app.inject({
    method: "PUT",
    url: `${PAGE}/draft`,
    headers: authHeaders(),
    payload: {
      expectedGeneration: 1,
      content: { ...draft, heroSubheading: "<script>alert(1)</script>" },
    },
  });
  assert.equal(xss.statusCode, 400);
  assert.equal(xss.json().error, "invalid_content");
  assert.equal(JSON.stringify(xss.json()).includes("<script>"), false);

  const published = await app.inject({
    method: "POST",
    url: `${PAGE}/publish`,
    headers: authHeaders(),
    payload: {
      expectedGeneration: 1,
      note: "First public headline",
      content: { heroHeadline: "<script>alert(1)</script>" },
    },
  });
  assert.equal(published.statusCode, 200);
  const publishedBody = published.json() as {
    generation: number;
    publishedRevision: number;
    published: { heroHeadline: string };
    revisions: Array<{ source: string; note: string }>;
  };
  assert.equal(publishedBody.generation, 2);
  assert.equal(publishedBody.publishedRevision, 1);
  assert.equal(publishedBody.published.heroHeadline, draft.heroHeadline);
  assert.equal(publishedBody.revisions[0]?.source, "publish");
  assert.equal(publishedBody.revisions[0]?.note, "First public headline");

  const second = cloneAgedVetLandingContent(draft);
  second.heroHeadline = "A second headline";
  const savedSecond = await app.inject({
    method: "PUT",
    url: `${PAGE}/draft`,
    headers: authHeaders(),
    payload: { expectedGeneration: 2, content: second },
  });
  assert.equal(savedSecond.statusCode, 200);
  const publishedSecond = await app.inject({
    method: "POST",
    url: `${PAGE}/publish`,
    headers: authHeaders(),
    payload: { expectedGeneration: savedSecond.json().generation },
  });
  assert.equal(publishedSecond.statusCode, 200);
  assert.equal(publishedSecond.json().published.heroHeadline, "A second headline");

  const rolled = await app.inject({
    method: "POST",
    url: `${PAGE}/rollback`,
    headers: authHeaders(),
    payload: { expectedGeneration: publishedSecond.json().generation, revision: 1, note: "Restore the first headline" },
  });
  assert.equal(rolled.statusCode, 200);
  const rolledBody = rolled.json() as {
    draft: { heroHeadline: string };
    published: { heroHeadline: string };
    revisions: Array<{ source: string; rolledBackFrom: number | null }>;
  };
  assert.equal(rolledBody.published.heroHeadline, draft.heroHeadline);
  assert.equal(rolledBody.draft.heroHeadline, draft.heroHeadline);
  assert.equal(rolledBody.revisions.at(-1)?.source, "rollback");
  assert.equal(rolledBody.revisions.at(-1)?.rolledBackFrom, 1);

  const publicRead = await app.inject({ method: "GET", url: `${PAGE}/published`, headers: authHeaders() });
  assert.equal(publicRead.statusCode, 200);
  assert.equal(publicRead.json().content.heroHeadline, draft.heroHeadline);
  assert.equal(publicRead.json().draft, undefined);

  const settings = await app.inject({
    method: "GET",
    url: "/admin/v1/runtime-settings",
    headers: authHeaders(),
  });
  assert.equal(settings.statusCode, 200);
  const settingsText = settings.body;
  assert.equal(settingsText.includes("marketing.landing_page.aged_vet_leads"), false);
  assert.equal(settingsText.includes("A second headline"), false);
  assert.equal(settingsText.includes(draft.heroHeadline), false);
  await app.close();
});

test("revision history keeps the published copy when the cap is exceeded", async () => {
  const app = await buildApp();
  let generation = 0;
  for (let index = 0; index < LANDING_CONTENT_REVISION_CAP + 2; index += 1) {
    const content = cloneAgedVetLandingContent();
    content.heroHeadline = `Headline ${index}`;
    const saved = await app.inject({
      method: "PUT",
      url: `${PAGE}/draft`,
      headers: authHeaders(),
      payload: { expectedGeneration: generation, content },
    });
    assert.equal(saved.statusCode, 200, saved.body);
    generation = saved.json().generation;
    const published = await app.inject({
      method: "POST",
      url: `${PAGE}/publish`,
      headers: authHeaders(),
      payload: { expectedGeneration: generation, note: `Pass ${index}` },
    });
    assert.equal(published.statusCode, 200, published.body);
    generation = published.json().generation;
    assert.ok(published.json().revisions.length <= LANDING_CONTENT_REVISION_CAP);
  }
  const latest = await app.inject({ method: "GET", url: PAGE, headers: authHeaders() });
  const body = latest.json() as {
    published: { heroHeadline: string };
    revisions: Array<{ content: { heroHeadline: string } }>;
  };
  assert.equal(body.published.heroHeadline, `Headline ${LANDING_CONTENT_REVISION_CAP + 1}`);
  assert.equal(body.revisions.length, LANDING_CONTENT_REVISION_CAP);
  assert.equal(
    body.revisions.some((revision) => revision.content.heroHeadline === body.published.heroHeadline),
    true
  );
  assert.equal(AGED_VET_LANDING_DEFAULTS.heroHeadline.includes("Headline"), false);
  await app.close();
});
