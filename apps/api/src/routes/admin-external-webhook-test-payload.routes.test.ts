import assert from "node:assert/strict";
import crypto from "node:crypto";
import { after, before, describe, test } from "node:test";

import Fastify, { type FastifyInstance } from "fastify";
import { PrismaClient } from "@prisma/client";

import {
  encryptExternalWebhookSigningSecret,
  EXTERNAL_WEBHOOK_CREDENTIAL_KEY_ENV,
  sealExternalWebhookEndpoint,
} from "../lib/external-webhook-credentials.js";
import type { PinnedHttpsRequest, PinnedHttpsResult } from "../lib/external-webhook-http.js";
import type {
  ExternalWebhookResolvedAddress,
  ExternalWebhookResolver,
} from "../lib/external-webhook-url-policy.js";
import { prisma } from "../lib/db.js";
import {
  EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS_ENV,
  EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG,
} from "../services/external-webhook/external-webhook-test-payload.js";
import { signExternalWebhookBody } from "../services/external-webhook/external-webhook-contract.js";
import { adminExternalWebhookConfigRoutes } from "./admin-external-webhook-config.js";

const ADMIN_KEY = "external-webhook-test-payload-admin-key";
const CREDENTIAL_KEY = "test-external-webhook-payload-key-not-real";
const TEST_HOST = "sandbox-hooks.example.com";
const clients: string[] = [];
const posts: PinnedHttpsRequest[] = [];
const env: NodeJS.ProcessEnv = {
  [EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG]: "false",
  [EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS_ENV]: TEST_HOST,
};
let answers: readonly ExternalWebhookResolvedAddress[] = [{ address: "8.8.8.8", family: 4 }];
let observation: PinnedHttpsResult = {
  httpStatus: 204,
  timedOut: false,
  requestLeftSa360: true,
  refusedRedirect: false,
};
let postError: Error | null = null;
let postGate: Promise<void> | null = null;
let postStarted: (() => void) | null = null;
let app: FastifyInstance;
let seq = 0;

const resolver: ExternalWebhookResolver = async () => answers;
const post = async (input: PinnedHttpsRequest): Promise<PinnedHttpsResult> => {
  posts.push(input);
  postStarted?.();
  if (postGate) await postGate;
  if (postError) throw postError;
  return observation;
};

const savedEnv = {
  admin: process.env.ADMIN_API_KEY,
  alias: process.env.SA360_ADMIN_KEY,
  credential: process.env[EXTERNAL_WEBHOOK_CREDENTIAL_KEY_ENV],
};

describe("external webhook controlled test payload", { concurrency: 1 }, () => {
  before(async () => {
    process.env.ADMIN_API_KEY = ADMIN_KEY;
    delete process.env.SA360_ADMIN_KEY;
    process.env[EXTERNAL_WEBHOOK_CREDENTIAL_KEY_ENV] = CREDENTIAL_KEY;
    app = Fastify({ logger: false });
    await app.register(adminExternalWebhookConfigRoutes, {
      prefix: "/admin/v1",
      db: prisma,
      resolve: resolver,
      env,
      testPost: post,
    });
  });

  after(async () => {
    await app.close();
    if (clients.length > 0) {
      await prisma.clientAccount.deleteMany({ where: { clientAccountId: { in: clients } } });
    }
    restore("ADMIN_API_KEY", savedEnv.admin);
    restore("SA360_ADMIN_KEY", savedEnv.alias);
    restore(EXTERNAL_WEBHOOK_CREDENTIAL_KEY_ENV, savedEnv.credential);
  });

  test("stays off by default and requires explicit operator approval", async () => {
    const clientAccountId = await createDestination("off");
    const before = posts.length;
    const disabled = await send(clientAccountId, requestBody(1));
    assert.equal(disabled.statusCode, 409);
    assert.equal(disabled.json().error, "feature_disabled");
    assert.equal(posts.length, before);

    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    const unapproved = await send(clientAccountId, { ...requestBody(1), approved: false });
    assert.equal(unapproved.statusCode, 400);
    assert.equal(unapproved.json().error, "invalid_body");
    assert.equal(posts.length, before);

    const foreign = await app.inject({
      method: "POST",
      url: `${base(clientAccountId)}/test-payload`,
      headers: { ...admin(), "x-sa360-client-portal-key": "portal" },
      payload: requestBody(1),
    });
    assert.equal(foreign.statusCode, 403);
    assert.equal(foreign.json().error, "forbidden");
    assert.equal(posts.length, before);
  });

  test("reports readiness without exposing the URL and requires an allowlisted sandbox host", async () => {
    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    const clientAccountId = await createDestination("ready", {
      url: `https://${TEST_HOST}/private/path-token`,
    });
    const status = await app.inject({
      method: "GET",
      url: base(clientAccountId),
      headers: admin(),
    });
    assert.equal(status.statusCode, 200);
    const body = status.json();
    assert.equal(body.readiness.configurationReady, true);
    assert.equal(body.readiness.deliveryRuntimeEnabled, false);
    assert.equal(body.readiness.staticDeliveryGatesReady, false);
    assert.equal(body.readiness.testPayload.implemented, true);
    assert.equal(body.readiness.testPayload.enabledByEnvironment, true);
    assert.equal(body.readiness.testPayload.hostnameAllowed, true);
    assert.equal(JSON.stringify(body).includes("path-token"), false);

    env[EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS_ENV] = "different.example.com";
    const blocked = await send(clientAccountId, requestBody(1));
    assert.equal(blocked.statusCode, 409);
    assert.equal(blocked.json().error, "sandbox_host_not_allowed");
    env[EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS_ENV] = TEST_HOST;
  });

  test("sends a synthetic non-consumer body with a stable replay key", async () => {
    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    const clientAccountId = await createDestination("accepted", { authMode: "hmac_sha256" });
    const requestId = crypto.randomUUID();
    const before = posts.length;
    observation = {
      httpStatus: 204,
      timedOut: false,
      requestLeftSa360: true,
      refusedRedirect: false,
    };
    const accepted = await send(clientAccountId, requestBody(1, requestId));
    assert.equal(accepted.statusCode, 200);
    const receipt = accepted.json();
    assert.equal(receipt.outcome, "http_accepted");
    assert.equal(receipt.httpAccepted, true);
    assert.equal(receipt.provesCrmCreation, false);
    assert.equal(receipt.postsLead, false);
    assert.equal(receipt.consumerLeadData, false);
    assert.deepEqual(receipt.proves, ["http_2xx"]);
    assert.equal(receipt.retryScheduled, false);
    assert.equal(posts.length, before + 1);
    const sent = posts.at(-1);
    assert.ok(sent);
    assert.equal(sent.headers["X-SA360-Test-Payload"], "true");
    assert.equal(sent.headers["X-SA360-Contract"], "sa360.external_webhook.test.v1");
    assert.equal(sent.headers["X-SA360-Idempotency-Key"], receipt.idempotencyKey);
    assert.equal(
      sent.headers["X-SA360-Signature"],
      signExternalWebhookBody(`synthetic-secret-${clientAccountId}`, sent.body)
    );
    assert.equal(sent.body.includes('"testPayload":true'), true);
    assert.equal(sent.body.includes('"consumerLeadData":false'), true);
    assert.equal(sent.body.includes("@example.invalid"), true);

    const firstBody = sent.body;
    const replay = await send(clientAccountId, requestBody(1, requestId));
    assert.equal(replay.statusCode, 200);
    assert.equal(replay.json().replayed, false);
    assert.equal(replay.json().idempotencyKey, receipt.idempotencyKey);
    assert.equal(posts.length, before + 2);
    assert.equal(posts.at(-1)?.headers["X-SA360-Idempotency-Key"], receipt.idempotencyKey);
    assert.equal(posts.at(-1)?.body, firstBody);
  });

  test("classifies timeout, 4xx, 5xx, and redirect without retrying", async () => {
    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    const scenarios: Array<{
      label: string;
      observed: PinnedHttpsResult;
      outcome: string;
      httpStatus: number | null;
    }> = [
      {
        label: "timeout",
        observed: { httpStatus: null, timedOut: true, requestLeftSa360: true, refusedRedirect: false },
        outcome: "uncertain",
        httpStatus: null,
      },
      {
        label: "client",
        observed: { httpStatus: 422, timedOut: false, requestLeftSa360: true, refusedRedirect: false },
        outcome: "failed",
        httpStatus: 422,
      },
      {
        label: "server",
        observed: { httpStatus: 503, timedOut: false, requestLeftSa360: true, refusedRedirect: false },
        outcome: "uncertain",
        httpStatus: 503,
      },
      {
        label: "redirect",
        observed: { httpStatus: 302, timedOut: false, requestLeftSa360: true, refusedRedirect: true },
        outcome: "uncertain",
        httpStatus: 302,
      },
    ];
    for (const scenario of scenarios) {
      const clientAccountId = await createDestination(scenario.label);
      observation = scenario.observed;
      const before = posts.length;
      const response = await send(clientAccountId, requestBody(1));
      assert.equal(response.statusCode, 200);
      assert.equal(response.json().outcome, scenario.outcome);
      assert.equal(response.json().httpStatus, scenario.httpStatus);
      assert.equal(response.json().httpAccepted, false);
      assert.equal(response.json().retryScheduled, false);
      assert.equal(response.json().provesCrmCreation, false);
      assert.equal(response.json().transportObservationAvailable, true);
      assert.equal(posts.length, before + 1);
    }

    const thrownClient = await createDestination("thrown");
    postError = new Error("synthetic transport failed before an observation");
    const thrown = await send(thrownClient, requestBody(1));
    postError = null;
    assert.equal(thrown.statusCode, 200);
    assert.equal(thrown.json().outcome, "uncertain");
    assert.equal(thrown.json().requestLeftSa360, null);
    assert.equal(thrown.json().transportObservationAvailable, false);
    assert.equal(thrown.json().retryScheduled, false);
  });

  test("revalidates private DNS, requires a disabled destination, and isolates tenants", async () => {
    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    const privateClient = await createDestination("private");
    const before = posts.length;
    answers = [{ address: "10.0.0.8", family: 4 }];
    const privateResponse = await send(privateClient, requestBody(1));
    assert.equal(privateResponse.statusCode, 409);
    assert.equal(privateResponse.json().error, "endpoint_rejected");
    assert.equal(privateResponse.json().code, "dns_private");
    assert.equal(posts.length, before);
    answers = [{ address: "8.8.8.8", family: 4 }];

    const enabledClient = await createDestination("enabled", { enabled: true });
    const enabledResponse = await send(enabledClient, requestBody(1));
    assert.equal(enabledResponse.statusCode, 409);
    assert.equal(enabledResponse.json().error, "destination_must_be_disabled");
    assert.equal(posts.length, before);

    await createDestination("tenant-a");
    const tenantB = await createClient("tenant-b");
    const mismatch = await send(tenantB, requestBody(1));
    assert.equal(mismatch.statusCode, 409);
    assert.equal(mismatch.json().error, "destination_missing");
    assert.equal(posts.length, before);
  });

  test("holds activation behind the disabled-destination synthetic POST", async () => {
    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    answers = [{ address: "8.8.8.8", family: 4 }];
    observation = {
      httpStatus: 204,
      timedOut: false,
      requestLeftSa360: true,
      refusedRedirect: false,
    };
    const clientAccountId = await createDestination("activation-race");
    let releasePost!: () => void;
    postGate = new Promise<void>((resolve) => {
      releasePost = resolve;
    });
    const started = new Promise<void>((resolve) => {
      postStarted = resolve;
    });
    try {
      const testRequest = send(clientAccountId, requestBody(1));
      await started;
      let activationSettled = false;
      const activation = activate(clientAccountId, {
        requestId: crypto.randomUUID(),
        expectedRevision: 1,
        enabled: true,
      }).then((response) => {
        activationSettled = true;
        return response;
      });
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(activationSettled, false);
      releasePost();
      const [testResponse, activationResponse] = await Promise.all([testRequest, activation]);
      assert.equal(testResponse.statusCode, 200);
      assert.equal(testResponse.json().outcome, "http_accepted");
      assert.equal(activationResponse.statusCode, 200);
      assert.equal(activationResponse.json().enabled, true);
    } finally {
      releasePost();
      postGate = null;
      postStarted = null;
    }
  });

  test("fails closed before posting when the client lock is busy", async () => {
    env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG] = "true";
    answers = [{ address: "8.8.8.8", family: 4 }];
    const clientAccountId = await createDestination("busy-lock");
    let releaseLock!: () => void;
    const lockGate = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let locked!: () => void;
    const lockAcquired = new Promise<void>((resolve) => {
      locked = resolve;
    });
    const holderDb = new PrismaClient({
      datasources: { db: { url: process.env.DATABASE_URL! } },
    });
    const holder = holderDb.$transaction(
      async (tx) => {
        await tx.$queryRaw`
          SELECT "clientAccountId"
          FROM "ClientAccount"
          WHERE "clientAccountId" = ${clientAccountId}
          FOR UPDATE
        `;
        locked();
        await lockGate;
      },
      { timeout: 10_000 }
    );
    try {
      await lockAcquired;
      const before = posts.length;
      const response = await send(clientAccountId, requestBody(1));
      assert.equal(response.statusCode, 409);
      assert.equal(response.json().error, "destination_busy");
      assert.equal(posts.length, before);
    } finally {
      releaseLock();
      await holder;
      await holderDb.$disconnect();
    }
  });
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function admin(): Record<string, string> {
  return { "x-sa360-admin-key": ADMIN_KEY };
}

function base(clientAccountId: string): string {
  return `/admin/v1/clients/${clientAccountId}/external-webhook`;
}

function requestBody(expectedRevision: number, requestId = crypto.randomUUID()) {
  return { requestId, expectedRevision, approved: true };
}

function send(clientAccountId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "POST",
    url: `${base(clientAccountId)}/test-payload`,
    headers: admin(),
    payload,
  });
}

function activate(clientAccountId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: "PUT",
    url: `${base(clientAccountId)}/activation`,
    headers: admin(),
    payload,
  });
}

async function createClient(label: string): Promise<string> {
  seq += 1;
  const clientAccountId = `ewt${label}${seq}${Date.now().toString(36)}`
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 80);
  await prisma.clientAccount.create({
    data: { clientAccountId, clientDisplayName: "External webhook synthetic test" },
  });
  clients.push(clientAccountId);
  return clientAccountId;
}

async function createDestination(
  label: string,
  options: {
    url?: string;
    enabled?: boolean;
    authMode?: "none" | "hmac_sha256";
  } = {}
): Promise<string> {
  const clientAccountId = await createClient(label);
  const sealed = await sealExternalWebhookEndpoint(
    options.url ?? `https://${TEST_HOST}/receiver/${label}`,
    resolver
  );
  assert.equal(sealed.ok, true);
  if (!sealed.ok) throw new Error("test destination did not seal");
  const authMode = options.authMode ?? "none";
  const secret =
    authMode === "hmac_sha256"
      ? encryptExternalWebhookSigningSecret(`synthetic-secret-${clientAccountId}`)
      : null;
  await prisma.clientExternalWebhookDestination.create({
    data: {
      clientAccountId,
      kind: authMode === "hmac_sha256" ? "external_https" : "ghl_inbound",
      authMode,
      endpointUrlCiphertext: sealed.endpoint.ciphertext,
      endpointUrlFingerprint: sealed.endpoint.fingerprint,
      endpointHost: sealed.endpoint.hostname,
      signingSecretCiphertext: secret?.ciphertext ?? null,
      signingSecretFingerprint: secret?.fingerprint ?? null,
      enabled: options.enabled ?? false,
    },
  });
  return clientAccountId;
}
