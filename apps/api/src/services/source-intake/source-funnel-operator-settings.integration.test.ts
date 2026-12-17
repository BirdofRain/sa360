import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import type { FastifyInstance } from "fastify";
import Fastify from "fastify";

type InjectResponse = {
  statusCode: number;
  body: string;
  json(): unknown;
};

import { adminSourceFunnelSettingsRoutes } from "../../routes/admin-source-funnel-settings.js";
import { publicFunnelOperatorSettingsRoutes } from "../../routes/public-funnel-operator-settings.js";
import { prisma } from "../../lib/db.js";
const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim();
const runIntegration = Boolean(integrationUrlRaw);
const HEADER = "x-sa360-admin-key";
const ADMIN_KEY = "funnel-settings-integration";
const URL = "https://api.leadconnectorhq.com/widget/booking/integration-test";

describe("Source funnel operator settings", { skip: !runIntegration }, () => {
  let app: FastifyInstance;
  let sourceFunnelId: string;
  let parentUrlKey: string;

  before(async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    process.env.SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED = "true";
    app = Fastify({ logger: false });
    await app.register(adminSourceFunnelSettingsRoutes, { prefix: "/admin/v1" });
    await app.register(publicFunnelOperatorSettingsRoutes, { prefix: "/public/v1" });

    const slug = `learn-operator-settings-${randomUUID().slice(0, 8)}`;
    const funnel = await prisma.sourceFunnel.create({
      data: {
        provider: "leadcapture_io",
        parentUrlKey: `go.lifeinsuranceforvets.com/${slug}`,
        pageSlug: slug,
        associationStatus: "confirmed",
      },
    });
    sourceFunnelId = funnel.id;
    parentUrlKey = funnel.parentUrlKey!;
  });

  after(async () => {
    await prisma.sourceFunnelOperatorSettingsAudit.deleteMany({ where: { sourceFunnelId } });
    await prisma.sourceFunnelOperatorSettings.deleteMany({ where: { sourceFunnelId } });
    await prisma.sourceFunnel.deleteMany({ where: { id: sourceFunnelId } });
    await app.close();
  });

  function admin(
    method: "GET" | "PUT" | "POST",
    path: string,
    payload?: Record<string, unknown>
  ): Promise<InjectResponse> {
    return app.inject({
      method,
      url: path,
      headers: { [HEADER]: ADMIN_KEY },
      payload,
    }) as Promise<InjectResponse>;
  }

  it("saves draft, rejects http URL, publishes, exposes public read, and rolls back", async () => {
    const initial = await admin("GET", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings`);
    assert.equal(initial.statusCode, 200);
    const initialBody = initial.json() as { settings: { revision: number } };
    assert.equal(initialBody.settings.revision, 1);

    const bad = await admin("PUT", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings`, {
      expectedRevision: 1,
      schedulingUrl: "http://insecure.example/book",
      ctaEnabled: false,
      ctaLabel: null,
    });
    assert.equal(bad.statusCode, 400);

    const saved = await admin("PUT", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings`, {
      expectedRevision: 1,
      schedulingUrl: URL,
      ctaEnabled: true,
      ctaLabel: "Schedule a call",
    });
    assert.equal(saved.statusCode, 200, String(saved.body));
    const savedBody = saved.json() as { settings: { revision: number; preview: { schedulingHost: string | null } } };
    assert.equal(savedBody.settings.revision, 2);
    assert.equal(savedBody.settings.preview.schedulingHost, "api.leadconnectorhq.com");

    const published = await admin("POST", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings/publish`, {
      expectedRevision: 2,
    });
    assert.equal(published.statusCode, 200);
    const publishedBody = published.json() as { settings: { configVersion: number } };
    assert.equal(publishedBody.settings.configVersion, 1);

    const publicRead = await app.inject({
      method: "GET",
      url: `/public/v1/funnel-operator-settings?parentUrlKey=${encodeURIComponent(parentUrlKey)}`,
    });
    assert.equal(publicRead.statusCode, 200);
    const publicBody = publicRead.json() as { settings: { schedulingUrl: string; fallback: boolean } };
    assert.equal(publicBody.settings.schedulingUrl, URL);
    assert.equal(publicBody.settings.fallback, false);

    const nextDraft = await admin("PUT", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings`, {
      expectedRevision: 3,
      schedulingUrl: "https://api.leadconnectorhq.com/widget/booking/replacement",
      ctaEnabled: false,
      ctaLabel: null,
    });
    assert.equal(nextDraft.statusCode, 200);

    const publishTwo = await admin("POST", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings/publish`, {
      expectedRevision: 4,
    });
    assert.equal(publishTwo.statusCode, 200);

    const rolled = await admin("POST", `/admin/v1/source-funnels/${sourceFunnelId}/operator-settings/rollback`, {
      expectedRevision: 5,
    });
    assert.equal(rolled.statusCode, 200);
    const rolledBody = rolled.json() as { settings: { published: { schedulingUrl: string | null } } };
    assert.equal(rolledBody.settings.published.schedulingUrl, URL);
  });
});