import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";

import { CLIENT_PORTAL_ASSERTION_HEADER } from "@sa360/shared/client-portal-assertion";
import { CLIENT_PORTAL_KEY_HEADER } from "../lib/client-portal-auth.js";
import { WORKSPACE_KEY_HEADER } from "../lib/workspace-auth.js";
import { adminTeamWorkspaceRoutes } from "./admin-team-workspace.js";

const CLIENT = "alex_gross";
const ADMIN_KEY = "team-preview-test-key";

function createDb() {
  const writes: string[] = [];
  const db = {
    clientAccount: {
      findUnique: async (args: { where: { clientAccountId: string } }) => {
        if (args.where.clientAccountId !== CLIENT) return null;
        return {
          clientAccountId: CLIENT,
          clientDisplayName: "Alex Gross",
          portalDisplayName: "Alex",
          portalEnabled: false,
          portalLoginEmail: null,
          status: "onboarding",
        };
      },
      update: async () => {
        writes.push("update");
        throw new Error("unexpected write");
      },
      create: async () => {
        writes.push("create");
        throw new Error("unexpected write");
      },
    },
  };
  return { db, writes };
}

function env(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return {
    ADMIN_API_KEY: ADMIN_KEY,
    SA360_TEAM_WORKSPACE_ENABLED: "true",
    ...overrides,
  };
}

async function buildApp(options: { env?: NodeJS.ProcessEnv } = {}) {
  const { db, writes } = createDb();
  const app = Fastify();
  await app.register(adminTeamWorkspaceRoutes, {
    prefix: "/admin/v1",
    db: db as never,
    env: options.env ?? env(),
  });
  return { app, writes };
}

const previousAdminKey = process.env.ADMIN_API_KEY;
const previousAdminAlias = process.env.SA360_ADMIN_KEY;

test.before(() => {
  process.env.ADMIN_API_KEY = ADMIN_KEY;
  delete process.env.SA360_ADMIN_KEY;
});

test.after(() => {
  if (previousAdminKey === undefined) delete process.env.ADMIN_API_KEY;
  else process.env.ADMIN_API_KEY = previousAdminKey;
  if (previousAdminAlias === undefined) delete process.env.SA360_ADMIN_KEY;
  else process.env.SA360_ADMIN_KEY = previousAdminAlias;
});

test("preview identity does not require portal activation or a linked email", async () => {
  const { app } = await buildApp();
  const res = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview`,
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(res.statusCode, 200);
  const body = res.json() as { client: { clientAccountId: string; displayName: string } };
  assert.equal(body.client.clientAccountId, CLIENT);
  assert.equal(body.client.displayName, "Alex");
  await app.close();
});

test("preview stays off when the workspace flag is off and rejects foreign credentials", async () => {
  const disabled = await buildApp({ env: env({ SA360_TEAM_WORKSPACE_ENABLED: "false" }) });
  const off = await disabled.app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview`,
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(off.statusCode, 404);
  assert.equal(off.json().error, "team_workspace_disabled");
  await disabled.app.close();

  const { app } = await buildApp();
  const missing = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview`,
  });
  assert.equal(missing.statusCode, 401);
  const portal = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview`,
    headers: {
      "x-sa360-admin-key": ADMIN_KEY,
      [CLIENT_PORTAL_KEY_HEADER]: "portal-key",
    },
  });
  assert.equal(portal.statusCode, 403);
  const assertion = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview`,
    headers: {
      "x-sa360-admin-key": ADMIN_KEY,
      [CLIENT_PORTAL_ASSERTION_HEADER]: "assertion",
    },
  });
  assert.equal(assertion.statusCode, 403);
  const workspace = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview`,
    headers: {
      "x-sa360-admin-key": ADMIN_KEY,
      [WORKSPACE_KEY_HEADER]: "workspace-key",
    },
  });
  assert.equal(workspace.statusCode, 403);
  await app.close();
});

test("a query client id cannot override the path client, and there is no write or download route", async () => {
  const { app, writes } = await buildApp();
  const override = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview/lead-delivery?clientAccountId=other_client`,
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(override.statusCode, 400);
  assert.equal(override.json().error, "clientAccountId cannot be supplied");
  const post = await app.inject({
    method: "POST",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview/account`,
    headers: { "x-sa360-admin-key": ADMIN_KEY },
    payload: { clientDisplayName: "Changed" },
  });
  assert.equal(post.statusCode, 404);
  const download = await app.inject({
    method: "GET",
    url: `/admin/v1/team-workspace/clients/${CLIENT}/portal-preview/lead-orders/ord_1/exports/pkg_1/download`,
    headers: { "x-sa360-admin-key": ADMIN_KEY },
  });
  assert.equal(download.statusCode, 404);
  assert.deepEqual(writes, []);
  await app.close();
});
