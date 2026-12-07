import { isIP } from "node:net";

import { Prisma, type PrismaClient } from "@prisma/client";

import {
  decryptExternalWebhookSigningSecret,
  decryptExternalWebhookUrl,
  isExternalWebhookCredentialEncryptionConfigured,
} from "../../lib/external-webhook-credentials.js";
import {
  EXTERNAL_WEBHOOK_MAX_RESPONSE_BYTES,
  EXTERNAL_WEBHOOK_POST_TIMEOUT_MS,
  postPinnedHttps,
  type PinnedHttpsRequest,
  type PinnedHttpsResult,
} from "../../lib/external-webhook-http.js";
import {
  nodeExternalWebhookResolver,
  validateExternalWebhookUrl,
  type ExternalWebhookResolver,
  type ExternalWebhookUrlRejection,
} from "../../lib/external-webhook-url-policy.js";
import { logger } from "../../lib/logger.js";
import {
  classifyExternalWebhookResponse,
  EXTERNAL_WEBHOOK_DOES_NOT_PROVE,
  EXTERNAL_WEBHOOK_HEADERS,
  signExternalWebhookBody,
} from "./external-webhook-contract.js";
import { canonicalJson } from "./external-webhook-payload.js";

export const EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG = "SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED";
export const EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS_ENV = "SA360_EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS";
export const EXTERNAL_WEBHOOK_TEST_CONTRACT_VERSION = "sa360.external_webhook.test.v1" as const;
export const EXTERNAL_WEBHOOK_TEST_IDEMPOTENCY_PREFIX = "external-webhook-test";

export type ExternalWebhookTestPost = (input: PinnedHttpsRequest) => Promise<PinnedHttpsResult>;

export type ExternalWebhookTestPayloadFailure = {
  ok: false;
  statusCode: 400 | 404 | 409 | 503;
  error:
    | "approval_required"
    | "client_not_found"
    | "credentials_unavailable"
    | "destination_busy"
    | "destination_invalid"
    | "destination_missing"
    | "destination_must_be_disabled"
    | "endpoint_rejected"
    | "feature_disabled"
    | "revision_conflict"
    | "sandbox_host_not_allowed";
  code?: ExternalWebhookUrlRejection;
  replayed: false;
};

export type ExternalWebhookTestPayloadReceipt = {
  ok: true;
  replayed: false;
  testPayload: true;
  postsLead: false;
  consumerLeadData: false;
  contractVersion: typeof EXTERNAL_WEBHOOK_TEST_CONTRACT_VERSION;
  clientAccountId: string;
  requestId: string;
  idempotencyKey: string;
  hostname: string;
  destinationRevision: number;
  outcome: "http_accepted" | "retryable" | "failed" | "uncertain";
  httpStatus: number | null;
  requestLeftSa360: boolean | null;
  transportObservationAvailable: boolean;
  httpAccepted: boolean;
  retryScheduled: false;
  proves: readonly string[];
  doesNotProve: typeof EXTERNAL_WEBHOOK_DOES_NOT_PROVE;
  provesCrmCreation: false;
};

export type ExternalWebhookTestPayloadResult =
  | ExternalWebhookTestPayloadReceipt
  | ExternalWebhookTestPayloadFailure;

export type ExternalWebhookTestPayloadReadiness = {
  implemented: true;
  enabledByEnvironment: boolean;
  hostnameAllowed: boolean;
  requiresOperatorApproval: true;
  requiresDisabledDestination: true;
  sandboxEndpointOnly: true;
  observableReceipt: true;
  consumerLeadData: false;
  postsLead: false;
};

type PreparedExternalWebhookTestPayload = {
  ok: true;
  clientAccountId: string;
  requestId: string;
  idempotencyKey: string;
  hostname: string;
  destinationId: string;
  destinationRevision: number;
  endpointUrlFingerprint: string;
  kind: "ghl_inbound" | "external_https";
  authMode: "none" | "hmac_sha256";
  signingSecretFingerprint: string | null;
  request: PinnedHttpsRequest;
};

export function isExternalWebhookTestPayloadEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[EXTERNAL_WEBHOOK_TEST_PAYLOAD_FLAG]?.trim() === "true";
}

export function externalWebhookTestPayloadReadiness(
  hostname: string | null,
  env: NodeJS.ProcessEnv = process.env
): ExternalWebhookTestPayloadReadiness {
  return {
    implemented: true,
    enabledByEnvironment: isExternalWebhookTestPayloadEnabled(env),
    hostnameAllowed: hostname !== null && allowedTestHosts(env).has(hostname.toLowerCase()),
    requiresOperatorApproval: true,
    requiresDisabledDestination: true,
    sandboxEndpointOnly: true,
    observableReceipt: true,
    consumerLeadData: false,
    postsLead: false,
  };
}

/**
 * Sends one operator-approved, non-consumer payload to a saved disabled
 * destination. The independent feature flag and exact-host allowlist are
 * fail-closed. The stable request id becomes the receiver idempotency key.
 * SA360 does not persist synthetic payloads or receipts; receiver-side
 * deduplication remains mandatory if an operator repeats a request.
 */
export async function sendExternalWebhookTestPayload(
  db: PrismaClient,
  input: {
    clientAccountId: string;
    requestId: string;
    expectedRevision: number;
    approved: true;
  },
  deps: {
    env?: NodeJS.ProcessEnv;
    resolve?: ExternalWebhookResolver;
    post?: ExternalWebhookTestPost;
  } = {}
): Promise<ExternalWebhookTestPayloadResult> {
  const env = deps.env ?? process.env;
  if (!isExternalWebhookTestPayloadEnabled(env)) return failure(409, "feature_disabled");
  if (input.approved !== true) return failure(400, "approval_required");

  const clientAccountId = input.clientAccountId.trim();
  if (!clientAccountId) return failure(404, "client_not_found");
  const resolve = deps.resolve ?? nodeExternalWebhookResolver;
  const prepared = await prepareExternalWebhookTestPayload(
    db,
    { ...input, clientAccountId },
    { env, resolve }
  );
  if (!prepared.ok) return prepared;
  let result: ExternalWebhookTestPayloadResult;
  try {
    result = await db.$transaction(
      (tx) =>
        executeExternalWebhookTestPayload(
          tx,
          prepared,
          deps.post ?? postPinnedHttps
        ),
      { timeout: EXTERNAL_WEBHOOK_POST_TIMEOUT_MS + 5_000 }
    );
  } catch (error) {
    if (isLockTimeout(error)) return failure(409, "destination_busy");
    throw error;
  }
  if (result.ok) {
    logger.info("external_webhook.test_payload_result", {
      clientAccountId,
      requestId: input.requestId,
      outcome: result.outcome,
      httpStatus: result.httpStatus,
      transportObservationAvailable: result.transportObservationAvailable,
    });
  }
  return result;
}

async function prepareExternalWebhookTestPayload(
  db: PrismaClient,
  input: {
    clientAccountId: string;
    requestId: string;
    expectedRevision: number;
    approved: true;
  },
  deps: {
    env: NodeJS.ProcessEnv;
    resolve: ExternalWebhookResolver;
  }
): Promise<PreparedExternalWebhookTestPayload | ExternalWebhookTestPayloadFailure> {
  const client = await db.clientAccount.findUnique({
    where: { clientAccountId: input.clientAccountId },
    select: { externalWebhookDestination: true },
  });
  if (!client) return failure(404, "client_not_found");
  const destination = client.externalWebhookDestination;
  if (!destination) return failure(409, "destination_missing");
  if (destination.enabled) return failure(409, "destination_must_be_disabled");
  if (destination.revision !== input.expectedRevision) return failure(409, "revision_conflict");
  if (!destinationConfigurationValid(destination)) return failure(409, "destination_invalid");
  if (!allowedTestHosts(deps.env).has(destination.endpointHost.toLowerCase())) {
    return failure(409, "sandbox_host_not_allowed");
  }
  if (!isExternalWebhookCredentialEncryptionConfigured()) {
    return failure(503, "credentials_unavailable");
  }

  let endpointUrl: string;
  try {
    endpointUrl = decryptExternalWebhookUrl(destination.endpointUrlCiphertext);
  } catch {
    return failure(503, "credentials_unavailable");
  }
  const accepted = await validateExternalWebhookUrl(endpointUrl, deps.resolve);
  if (!accepted.ok) return failure(409, "endpoint_rejected", accepted.code);
  if (accepted.hostname !== destination.endpointHost) return failure(409, "endpoint_rejected");
  const pinnedAddress = accepted.addresses[0];
  const addressFamily = pinnedAddress ? isIP(pinnedAddress) : 0;
  if (!pinnedAddress || (addressFamily !== 4 && addressFamily !== 6)) {
    return failure(409, "endpoint_rejected");
  }

  const idempotencyKey = externalWebhookTestIdempotencyKey(input.clientAccountId, input.requestId);
  const body = syntheticBody({
    clientAccountId: input.clientAccountId,
    requestId: input.requestId,
    idempotencyKey,
    destinationKind: destination.kind,
    destinationRevision: destination.revision,
  });
  let signature: string | null = null;
  if (destination.authMode === "hmac_sha256") {
    if (!destination.signingSecretCiphertext) return failure(409, "destination_invalid");
    try {
      signature = signExternalWebhookBody(
        decryptExternalWebhookSigningSecret(destination.signingSecretCiphertext),
        body
      );
    } catch {
      return failure(503, "credentials_unavailable");
    }
  }
  const target = new URL(accepted.canonicalUrl);
  const request = {
    hostname: accepted.hostname,
    port: target.port ? Number(target.port) : 443,
    pathAndQuery: `${target.pathname}${target.search}`,
    pinnedAddress,
    addressFamily,
    body,
    headers: testHeaders({
      idempotencyKey,
      destinationKind: destination.kind,
      destinationRevision: destination.revision,
      signature,
    }),
    timeoutMs: EXTERNAL_WEBHOOK_POST_TIMEOUT_MS,
    maxResponseBytes: EXTERNAL_WEBHOOK_MAX_RESPONSE_BYTES,
  } satisfies PinnedHttpsRequest;

  return {
    ok: true,
    clientAccountId: input.clientAccountId,
    requestId: input.requestId,
    idempotencyKey,
    hostname: destination.endpointHost,
    destinationId: destination.id,
    destinationRevision: destination.revision,
    endpointUrlFingerprint: destination.endpointUrlFingerprint,
    kind: destination.kind,
    authMode: destination.authMode,
    signingSecretFingerprint: destination.signingSecretFingerprint,
    request,
  };
}

async function executeExternalWebhookTestPayload(
  db: Prisma.TransactionClient,
  prepared: PreparedExternalWebhookTestPayload,
  post: ExternalWebhookTestPost
): Promise<ExternalWebhookTestPayloadResult> {
  await db.$executeRaw`SELECT set_config('lock_timeout', '1s', true)`;
  const locked = await db.$queryRaw<Array<{ clientAccountId: string }>>`
    SELECT "clientAccountId"
    FROM "ClientAccount"
    WHERE "clientAccountId" = ${prepared.clientAccountId}
    FOR UPDATE
  `;
  if (locked.length !== 1) return failure(404, "client_not_found");
  const destination = await db.clientExternalWebhookDestination.findUnique({
    where: { clientAccountId: prepared.clientAccountId },
  });
  if (!destination) return failure(409, "destination_missing");
  if (destination.enabled) return failure(409, "destination_must_be_disabled");
  if (
    destination.id !== prepared.destinationId ||
    destination.revision !== prepared.destinationRevision ||
    destination.endpointHost !== prepared.hostname ||
    destination.endpointUrlFingerprint !== prepared.endpointUrlFingerprint ||
    destination.kind !== prepared.kind ||
    destination.authMode !== prepared.authMode ||
    destination.signingSecretFingerprint !== prepared.signingSecretFingerprint
  ) {
    return failure(409, "revision_conflict");
  }

  let receipt: {
    outcome: ExternalWebhookTestPayloadReceipt["outcome"];
    httpStatus: number | null;
    requestLeftSa360: boolean | null;
    proves: readonly string[];
  };
  let transportObservationAvailable = true;
  try {
    const observed = await post(prepared.request);
    const classified = classifyExternalWebhookResponse({
      requestLeftSa360: observed.requestLeftSa360,
      httpStatus: observed.httpStatus,
      timedOut: observed.timedOut,
    });
    receipt = classified.ok
      ? classified.receipt
      : {
          outcome: "uncertain",
          httpStatus: observed.requestLeftSa360 ? observed.httpStatus : null,
          requestLeftSa360: observed.requestLeftSa360,
          proves: [],
        };
  } catch (error) {
    logger.warn("external_webhook.test_payload_failed", {
      clientAccountId: prepared.clientAccountId,
      requestId: prepared.requestId,
      errorName: error instanceof Error ? error.name : "Error",
    });
    transportObservationAvailable = false;
    receipt = {
      outcome: "uncertain",
      httpStatus: null,
      requestLeftSa360: null,
      proves: [],
    };
  }
  const result: ExternalWebhookTestPayloadReceipt = {
    ok: true,
    replayed: false,
    testPayload: true,
    postsLead: false,
    consumerLeadData: false,
    contractVersion: EXTERNAL_WEBHOOK_TEST_CONTRACT_VERSION,
    clientAccountId: prepared.clientAccountId,
    requestId: prepared.requestId,
    idempotencyKey: prepared.idempotencyKey,
    hostname: prepared.hostname,
    destinationRevision: prepared.destinationRevision,
    outcome: receipt.outcome,
    httpStatus: receipt.httpStatus,
    requestLeftSa360: receipt.requestLeftSa360,
    transportObservationAvailable,
    httpAccepted: receipt.outcome === "http_accepted",
    retryScheduled: false,
    proves: receipt.proves,
    doesNotProve: EXTERNAL_WEBHOOK_DOES_NOT_PROVE,
    provesCrmCreation: false,
  };
  return result;
}

function isLockTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const meta = "meta" in error && typeof error.meta === "object" && error.meta !== null ? error.meta : null;
  const metaCode = meta && "code" in meta ? meta.code : undefined;
  if (metaCode === "55P03") return true;
  return error instanceof Error && /lock timeout|55P03/i.test(error.message);
}

export function externalWebhookTestIdempotencyKey(clientAccountId: string, requestId: string): string {
  return `${EXTERNAL_WEBHOOK_TEST_IDEMPOTENCY_PREFIX}:${clientAccountId}:${requestId}`;
}

function syntheticBody(input: {
  clientAccountId: string;
  requestId: string;
  idempotencyKey: string;
  destinationKind: "ghl_inbound" | "external_https";
  destinationRevision: number;
}): string {
  return canonicalJson({
    consumerLeadData: false,
    contractVersion: EXTERNAL_WEBHOOK_TEST_CONTRACT_VERSION,
    destinationKind: input.destinationKind,
    destinationRevision: input.destinationRevision,
    fields: {
      email: "sa360-synthetic@example.invalid",
      first_name: "SA360",
      full_name: "SA360 Synthetic Receiver Test",
      last_name: "Synthetic Receiver Test",
      phone: "",
      state: "",
    },
    idempotencyKey: input.idempotencyKey,
    clientAccountId: input.clientAccountId,
    requestId: input.requestId,
    testPayload: true,
  });
}

function testHeaders(input: {
  idempotencyKey: string;
  destinationKind: "ghl_inbound" | "external_https";
  destinationRevision: number;
  signature: string | null;
}): Record<string, string> {
  return {
    "content-type": EXTERNAL_WEBHOOK_HEADERS.contentType,
    [EXTERNAL_WEBHOOK_HEADERS.contract]: EXTERNAL_WEBHOOK_TEST_CONTRACT_VERSION,
    [EXTERNAL_WEBHOOK_HEADERS.idempotencyKey]: input.idempotencyKey,
    [EXTERNAL_WEBHOOK_HEADERS.mappingMode]: "synthetic",
    [EXTERNAL_WEBHOOK_HEADERS.mappingContentKey]: "",
    [EXTERNAL_WEBHOOK_HEADERS.destinationKind]: input.destinationKind,
    [EXTERNAL_WEBHOOK_HEADERS.destinationRevision]: String(input.destinationRevision),
    "X-SA360-Test-Payload": "true",
    ...(input.signature ? { [EXTERNAL_WEBHOOK_HEADERS.signature]: input.signature } : {}),
  };
}

function allowedTestHosts(env: NodeJS.ProcessEnv): Set<string> {
  return new Set(
    (env[EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS_ENV] ?? "")
      .split(",")
      .map((host) => host.trim().toLowerCase())
      .filter((host) => host.length > 0 && !/[\s/:]/.test(host))
  );
}

function destinationConfigurationValid(row: {
  kind: "ghl_inbound" | "external_https";
  authMode: "none" | "hmac_sha256";
  endpointHost: string;
  signingSecretCiphertext: string | null;
  signingSecretFingerprint: string | null;
}): boolean {
  if (!row.endpointHost.trim()) return false;
  if (row.kind === "ghl_inbound" && row.authMode !== "none") return false;
  if (row.authMode === "none") {
    return row.signingSecretCiphertext == null && row.signingSecretFingerprint == null;
  }
  return Boolean(row.signingSecretCiphertext && row.signingSecretFingerprint);
}

function failure(
  statusCode: ExternalWebhookTestPayloadFailure["statusCode"],
  error: ExternalWebhookTestPayloadFailure["error"],
  code?: ExternalWebhookUrlRejection
): ExternalWebhookTestPayloadFailure {
  return { ok: false, statusCode, error, ...(code ? { code } : {}), replayed: false };
}
