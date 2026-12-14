import { isFunnelStepView, type FunnelStepView } from "@sa360/shared/public-funnel-view";

/**
 * Typed, fail-closed HTTP client for the private funnel engine. It holds no
 * secrets itself: the caller passes the base URL and key from the server
 * environment. Every response body is checked with the strict shared guard, so
 * a server regression that starts returning private configuration is rejected
 * here instead of rendering.
 */

export type EngineConfig = {
  baseUrl: string;
  key: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

export type EngineCaller = {
  host: string;
  sessionToken?: string;
  ip?: string;
  userAgent?: string;
};

export type EngineResult =
  | { kind: "ok"; status: 200 | 201; view: FunnelStepView; sessionToken?: string; expiresAt?: string; resumed?: boolean }
  | { kind: "rejected"; status: 422; view: FunnelStepView }
  | { kind: "conflict"; status: 409; view: FunnelStepView }
  | { kind: "gone" }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  | { kind: "not_found" }
  | { kind: "unavailable" };

export type StartRequest = {
  funnelKey?: string;
  landingPath: string;
  query: Record<string, string | string[]>;
  cookies: { fbc?: string; fbp?: string };
  referrer?: string;
};

const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;
const DEFAULT_TIMEOUT_MS = 8_000;
const MAX_RESPONSE_CHARS = 64_000;

export function engineConfigFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): EngineConfig | null {
  const baseUrl = env.SA360_FUNNEL_ENGINE_URL?.trim().replace(/\/+$/, "");
  const key = env.SA360_FUNNEL_ENGINE_KEY?.trim();
  if (!baseUrl || !key || key.length < 32) return null;
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  } catch {
    return null;
  }
  return { baseUrl, key };
}

function headersFor(config: EngineConfig, caller: EngineCaller, hasBody: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    "x-sa360-funnel-key": config.key,
    "x-sa360-funnel-host": caller.host,
  };
  if (hasBody) headers["content-type"] = "application/json";
  if (caller.sessionToken) headers["x-sa360-funnel-session"] = caller.sessionToken;
  if (caller.ip) headers["x-forwarded-for"] = caller.ip;
  if (caller.userAgent) headers["user-agent"] = caller.userAgent.slice(0, 256);
  return headers;
}

async function request(
  config: EngineConfig,
  caller: EngineCaller,
  method: "GET" | "POST",
  path: string,
  body?: unknown
): Promise<EngineResult> {
  const fetchImpl = config.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await fetchImpl(`${config.baseUrl}/internal/funnel/v1${path}`, {
      method,
      headers: headersFor(config, caller, body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch {
    return { kind: "unavailable" };
  }

  if (response.status === 410) return { kind: "gone" };
  if (response.status === 404) return { kind: "not_found" };
  if (response.status === 429) {
    const retry = Number(response.headers.get("retry-after"));
    return { kind: "rate_limited", retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? Math.min(retry, 3_600) : 30 };
  }
  if (![200, 201, 409, 422].includes(response.status)) return { kind: "unavailable" };

  let parsed: unknown;
  try {
    const text = await response.text();
    if (text.length > MAX_RESPONSE_CHARS) return { kind: "unavailable" };
    parsed = JSON.parse(text);
  } catch {
    return { kind: "unavailable" };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return { kind: "unavailable" };
  const envelope = parsed as Record<string, unknown>;
  if (!isFunnelStepView(envelope.view)) return { kind: "unavailable" };

  if (response.status === 409) return { kind: "conflict", status: 409, view: envelope.view };
  if (response.status === 422) return { kind: "rejected", status: 422, view: envelope.view };

  const sessionToken = typeof envelope.sessionToken === "string" ? envelope.sessionToken : undefined;
  if (sessionToken !== undefined && !SESSION_TOKEN_PATTERN.test(sessionToken)) return { kind: "unavailable" };
  return {
    kind: "ok",
    status: response.status as 200 | 201,
    view: envelope.view,
    ...(sessionToken ? { sessionToken } : {}),
    ...(typeof envelope.expiresAt === "string" ? { expiresAt: envelope.expiresAt } : {}),
    ...(envelope.resumed === true ? { resumed: true } : {}),
  };
}

export function startSession(config: EngineConfig, caller: EngineCaller, input: StartRequest) {
  return request(config, caller, "POST", "/sessions", input);
}

export function getCurrent(config: EngineConfig, caller: EngineCaller) {
  return request(config, caller, "GET", "/sessions/current");
}

export function submitAnswer(
  config: EngineConfig,
  caller: EngineCaller,
  input: { stepKey: string; revision: number; value?: string; contact?: Record<string, string> }
) {
  return request(config, caller, "POST", "/sessions/current/answers", input);
}

export function goBack(config: EngineConfig, caller: EngineCaller, input: { stepKey: string; revision: number }) {
  return request(config, caller, "POST", "/sessions/current/back", input);
}

export function submitConsent(
  config: EngineConfig,
  caller: EngineCaller,
  input: {
    stepKey: string;
    revision: number;
    consent: { accepted: boolean; disclosureVersionKey: string; disclosureTextHash: string };
    honeypot?: string;
  }
) {
  return request(config, caller, "POST", "/sessions/current/submit", input);
}
