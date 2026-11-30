import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import Fastify from "fastify";

import type { NativeFunnelView } from "@sa360/shared";

import { adminNativeFunnelRoutes } from "./admin-native-funnels.js";
import { publicNativeFunnelRoutes } from "./public-native-funnels.js";

const ADMIN_KEY = "native-funnel-test-key";
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

const VIEW: NativeFunnelView = {
  contractVersion: "native_funnel_v1",
  sourceFunnelId: "sf_native_sample",
  nativeFunnelId: "nf_sample",
  name: "Sample funnel",
  slug: "sample-funnel",
  publicRoute: "/f/sample-funnel",
  templateKey: "lal_basic_lead_capture",
  lifecycle: "draft",
  revision: 1,
  draft: { headline: "Sample headline", subheadline: "", bodyCopy: [], ctaLabel: "Get started" },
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
    sourceFunnelId: "sf_native_sample",
    persistence: "delegated_to_b01",
    adminEndpoint: "/admin/v1/source-funnels/sf_native_sample/operator-settings",
    storeAvailable: false,
  },
  attribution: {
    contractVersion: "native_funnel_v1",
    provider: "sa360_hosted",
    sourceFunnelId: "sf_native_sample",
    sourceCampaignId: "sa360_funnel:sample-funnel",
    publicRoute: "/f/sample-funnel",
    countsAvailable: false,
  },
};

type Calls = { reads: number; writes: number };

async function buildApp(env: NodeJS.ProcessEnv, calls: Calls) {
  const app = Fastify({ logger: false });
  await app.register(adminNativeFunnelRoutes, {
    env,
    service: {
      list: async () => {
        calls.reads += 1;
        return { ok: true, funnels: [VIEW] };
      },
      read: async () => {
        calls.reads += 1;
        return { ok: true, funnel: VIEW };
      },
      create: async () => {
        calls.writes += 1;
        return { ok: true, funnel: VIEW };
      },
      duplicate: async () => {
        calls.writes += 1;
        return { ok: true, funnel: { ...VIEW, sourceFunnelId: "sf_native_copy" } };
      },
      rename: async () => {
        calls.writes += 1;
        return { ok: true, funnel: VIEW };
      },
      saveDraft: async () => {
        calls.writes += 1;
        return { ok: true, funnel: VIEW };
      },
      publish: async () => {
        calls.writes += 1;
        return { ok: true, funnel: VIEW };
      },
      restore: async () => {
        calls.writes += 1;
        return { ok: true, funnel: VIEW };
      },
      archive: async () => {
        calls.writes += 1;
        return { ok: true, funnel: VIEW };
      },
    },
  });
  return app;
}

test("the native funnel routes never call a provider or activate delivery", () => {
  const admin = readFileSync(new URL("./admin-native-funnels.ts", import.meta.url), "utf8");
  const publicRoute = readFileSync(new URL("./public-native-funnels.ts", import.meta.url), "utf8");
  const service = readFileSync(
    path.join(repoRoot, "apps/api/src/services/native-funnel/native-funnel.service.ts"),
    "utf8"
  );
  const observer = readFileSync(
    path.join(repoRoot, "apps/admin-coc/src/lib/admin-coc-observer-access.ts"),
    "utf8"
  );

  assert.equal(observer.includes("native-funnel"), false);
  for (const source of [admin, publicRoute, service]) {
    assert.equal(source.includes("leadcapture.io"), false);
    assert.equal(/leadDeliveryEnabled:\s*true/.test(source), false);
    // B02's global sentinel document is not this contract's store.
    assert.equal(source.includes("adminRuntimeSetting"), false);
    assert.equal(source.includes("admin-runtime-setting"), false);
  }
  assert.match(admin, /SA360_NATIVE_FUNNEL_DRAFTS_ENABLED|isNativeFunnelDraftsEnabled/);
  assert.match(publicRoute, /isNativeFunnelPublicRenderingEnabled/);
  // Scheduling persistence stays on B01's contract, not on this table.
  assert.equal(service.includes("sourceFunnelOperatorSettings"), false);
});

test("every operator route is dark while the drafts flag is not exactly true", async () => {
  for (const flag of [undefined, "false", "1", "TRUE"]) {
    const calls: Calls = { reads: 0, writes: 0 };
    const app = await buildApp({ SA360_NATIVE_FUNNEL_DRAFTS_ENABLED: flag }, calls);
    process.env.ADMIN_API_KEY = ADMIN_KEY;

    const requests: { method: "GET" | "POST" | "PUT"; url: string; payload?: unknown }[] = [
      { method: "GET", url: "/native-funnels" },
      { method: "GET", url: "/native-funnels/sf_native_sample" },
      { method: "POST", url: "/native-funnels", payload: { name: "X", slug: "x-funnel", templateKey: "lal_basic_lead_capture" } },
      { method: "POST", url: "/native-funnels/sf_native_sample/duplicate", payload: {} },
      { method: "POST", url: "/native-funnels/sf_native_sample/rename", payload: { expectedRevision: 1, name: "Y" } },
      {
        method: "PUT",
        url: "/native-funnels/sf_native_sample/draft",
        payload: { expectedRevision: 1, content: VIEW.draft },
      },
      { method: "POST", url: "/native-funnels/sf_native_sample/publish", payload: { expectedRevision: 1 } },
      {
        method: "POST",
        url: "/native-funnels/sf_native_sample/restore",
        payload: { expectedRevision: 1, revisionNumber: 1 },
      },
      { method: "POST", url: "/native-funnels/sf_native_sample/archive", payload: { expectedRevision: 1 } },
    ];
    for (const request of requests) {
      const res = await app.inject({
        method: request.method,
        url: request.url,
        headers: { "x-sa360-admin-key": ADMIN_KEY },
        payload: request.payload as never,
      });
      assert.equal(res.statusCode, 404, `${request.method} ${request.url} with flag ${String(flag)}`);
      assert.equal(res.json().error, "native_funnel_drafts_disabled");
    }
    assert.deepEqual(calls, { reads: 0, writes: 0 });
    await app.close();
  }
});

test("a missing admin key, or a portal or workspace credential, cannot reach a write", async () => {
  const calls: Calls = { reads: 0, writes: 0 };
  const app = await buildApp({ SA360_NATIVE_FUNNEL_DRAFTS_ENABLED: "true" }, calls);
  process.env.ADMIN_API_KEY = ADMIN_KEY;

  const anonymous = await app.inject({ method: "GET", url: "/native-funnels" });
  assert.equal(anonymous.statusCode, 401);

  const wrongKey = await app.inject({
    method: "GET",
    url: "/native-funnels",
    headers: { "x-sa360-admin-key": "not-the-key" },
  });
  assert.equal(wrongKey.statusCode, 401);

  for (const header of [
    "x-sa360-client-portal-key",
    "x-sa360-client-portal-assertion",
    "x-sa360-workspace-key",
  ]) {
    const res = await app.inject({
      method: "POST",
      url: "/native-funnels",
      headers: { "x-sa360-admin-key": ADMIN_KEY, [header]: "present" },
      payload: { name: "X", slug: "x-funnel", templateKey: "lal_basic_lead_capture" },
    });
    assert.equal(res.statusCode, 403, header);
    assert.equal(res.json().error, "forbidden");
  }

  assert.deepEqual(calls, { reads: 0, writes: 0 });
  await app.close();
});

test("an unknown body key, including scheduling or delivery, is rejected before the service runs", async () => {
  const calls: Calls = { reads: 0, writes: 0 };
  const app = await buildApp({ SA360_NATIVE_FUNNEL_DRAFTS_ENABLED: "true" }, calls);
  process.env.ADMIN_API_KEY = ADMIN_KEY;

  const bodies: unknown[] = [
    { name: "X", slug: "x-funnel", templateKey: "lal_basic_lead_capture", leadDeliveryEnabled: true },
    { name: "X", slug: "x-funnel", templateKey: "lal_basic_lead_capture", credentials: { apiKey: "k" } },
    { name: "X", slug: "x-funnel", templateKey: "lal_basic_lead_capture", lifecycle: "published" },
  ];
  for (const payload of bodies) {
    const res = await app.inject({
      method: "POST",
      url: "/native-funnels",
      headers: { "x-sa360-admin-key": ADMIN_KEY },
      payload: payload as never,
    });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().error, "invalid_request");
  }

  const draft = await app.inject({
    method: "PUT",
    url: "/native-funnels/sf_native_sample/draft",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: { expectedRevision: 1, content: { ...VIEW.draft, schedulingUrl: "https://x.example" } },
  });
  assert.equal(draft.statusCode, 400);

  const missingRevision = await app.inject({
    method: "PUT",
    url: "/native-funnels/sf_native_sample/draft",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: { content: VIEW.draft },
  });
  assert.equal(missingRevision.statusCode, 400);

  assert.deepEqual(calls, { reads: 0, writes: 0 });
  await app.close();
});

test("an enabled flag reaches the service and returns the funnel contract", async () => {
  const calls: Calls = { reads: 0, writes: 0 };
  const app = await buildApp({ SA360_NATIVE_FUNNEL_DRAFTS_ENABLED: "true" }, calls);
  process.env.ADMIN_API_KEY = ADMIN_KEY;

  const list = await app.inject({
    method: "GET",
    url: "/native-funnels",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(list.statusCode, 200);
  assert.deepEqual((list.json() as { funnels: NativeFunnelView[] }).funnels[0]?.attribution, VIEW.attribution);

  const created = await app.inject({
    method: "POST",
    url: "/native-funnels",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: { name: "Sample funnel", slug: "sample-funnel", templateKey: "lal_basic_lead_capture" },
  });
  assert.equal(created.statusCode, 201);

  const duplicated = await app.inject({
    method: "POST",
    url: "/native-funnels/sf_native_sample/duplicate",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: {},
  });
  assert.equal(duplicated.statusCode, 201);
  const copy = (duplicated.json() as { funnel: NativeFunnelView }).funnel;
  assert.notEqual(copy.sourceFunnelId, VIEW.sourceFunnelId);

  assert.equal(calls.reads, 1);
  assert.equal(calls.writes, 2);
  await app.close();
});

test("a stale revision is a 409 that reports the current revision", async () => {
  const app = Fastify({ logger: false });
  await app.register(adminNativeFunnelRoutes, {
    env: { SA360_NATIVE_FUNNEL_DRAFTS_ENABLED: "true" },
    service: {
      saveDraft: async () => ({
        ok: false,
        status: 409,
        code: "revision_mismatch",
        message: "This funnel changed elsewhere. Reload the latest draft and try again.",
        revision: 7,
      }),
    },
  });
  process.env.ADMIN_API_KEY = ADMIN_KEY;

  const res = await app.inject({
    method: "PUT",
    url: "/native-funnels/sf_native_sample/draft",
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: { expectedRevision: 1, content: VIEW.draft },
  });
  assert.equal(res.statusCode, 409);
  const body = res.json() as { code: string; revision: number };
  assert.equal(body.code, "revision_mismatch");
  assert.equal(body.revision, 7);
  await app.close();
});

test("the public read is dark unless its own flag is exactly true", async () => {
  for (const flag of [undefined, "false", "TRUE"]) {
    let reads = 0;
    const app = Fastify({ logger: false });
    await app.register(publicNativeFunnelRoutes, {
      env: { SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED: flag },
      read: async () => {
        reads += 1;
        return { ok: false, status: 404, code: "not_found", message: "Not found." };
      },
    });
    const res = await app.inject({ method: "GET", url: "/native-funnels/sample-funnel" });
    assert.equal(res.statusCode, 404);
    assert.equal(reads, 0);
    await app.close();
  }
});

test("the drafts flag alone does not open the public read", async () => {
  let reads = 0;
  const app = Fastify({ logger: false });
  await app.register(publicNativeFunnelRoutes, {
    env: {
      SA360_NATIVE_FUNNEL_DRAFTS_ENABLED: "true",
      SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED: "false",
    },
    read: async () => {
      reads += 1;
      return { ok: false, status: 404, code: "not_found", message: "Not found." };
    },
  });
  const res = await app.inject({ method: "GET", url: "/native-funnels/sample-funnel" });
  assert.equal(res.statusCode, 404);
  assert.equal(reads, 0);
  await app.close();
});
