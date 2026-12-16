import { NextResponse } from "next/server";

import {
  getCurrent,
  goBack,
  startSession,
  submitAnswer,
  submitConsent,
  type EngineCaller,
  type EngineConfig,
  type EngineResult,
} from "./funnel-engine-http.ts";
import {
  collectQuery,
  DEFAULT_COOKIE_MAX_AGE_SECONDS,
  forwardedIp,
  FUNNEL_SESSION_COOKIE,
  FUNNEL_STARTED_MARKER,
  isHttpsRequest,
  isSameOriginPost,
  isValidFunnelSegment,
  readCookieValue,
  requestHost,
} from "./funnel-request.ts";
import { DEFAULT_FUNNEL_SEGMENT } from "./funnel-hosts.ts";

export type FunnelHandlerDeps = {
  /** Null when the flag is off or the engine is not configured. */
  config: EngineConfig | null;
  engineEnabled: boolean;
  now?: () => Date;
};

export type MutationKind = "answer" | "back" | "submit";

const NO_STORE = "no-store, private, max-age=0";
const MAX_FORM_BYTES = 20_000;
const CONTACT_FIELDS = ["firstName", "lastName", "email", "phone"] as const;

function baseHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { "cache-control": NO_STORE, "x-content-type-options": "nosniff", ...extra };
}

type SessionCookie = { value: string; secure: boolean; maxAgeSeconds: number };

function plain(status: number, text: string, extra: Record<string, string> = {}): Response {
  return new NextResponse(text, {
    status,
    headers: baseHeaders({ "content-type": "text/plain; charset=utf-8", ...extra }),
  });
}

/** Relative Location: never built from a request header, so it cannot be steered to another origin. */
function seeOther(location: string, cookie?: SessionCookie): Response {
  const response = new NextResponse(null, { status: 303, headers: baseHeaders({ location }) });
  if (cookie) {
    response.cookies.set({
      name: FUNNEL_SESSION_COOKIE,
      value: cookie.value,
      httpOnly: true,
      sameSite: "lax",
      secure: cookie.secure,
      path: "/funnel",
      maxAge: Math.max(0, Math.floor(cookie.maxAgeSeconds)),
    });
  }
  return response;
}

export function funnelPagePath(segment: string, params?: Record<string, string>): string {
  const query = params && Object.keys(params).length > 0 ? `?${new URLSearchParams(params).toString()}` : "";
  return `/funnel/${segment}${query}`;
}

function callerFrom(request: Request, token: string | undefined): EngineCaller | null {
  const host = requestHost(request.headers);
  if (!host) return null;
  const ip = forwardedIp(request.headers);
  const userAgent = request.headers.get("user-agent") ?? undefined;
  return { host, ...(token ? { sessionToken: token } : {}), ...(ip ? { ip } : {}), ...(userAgent ? { userAgent } : {}) };
}

function segmentOk(segment: string): boolean {
  return segment === DEFAULT_FUNNEL_SEGMENT || isValidFunnelSegment(segment);
}

function maxAgeFrom(expiresAt: string | undefined, now: Date): number {
  const parsed = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isNaN(parsed)) return DEFAULT_COOKIE_MAX_AGE_SECONDS;
  return Math.min(DEFAULT_COOKIE_MAX_AGE_SECONDS, Math.max(60, Math.floor((parsed - now.getTime()) / 1000)));
}

function startPathFor(segment: string): string {
  return `/funnel/${segment}/start`;
}

function failureResponse(result: EngineResult, segment: string): Response | null {
  switch (result.kind) {
    case "not_found":
      return plain(404, "Not Found");
    case "rate_limited":
      return seeOther(funnelPagePath(segment, { notice: "rate_limited" }));
    case "unavailable":
      return seeOther(funnelPagePath(segment, { notice: "unavailable" }));
    default:
      return null;
  }
}

/**
 * GET /funnel/[segment]/start. Creates or resumes the session with whatever
 * tracking the visitor arrived with, sets the session cookie, and redirects to
 * the clean URL. The redirect target never contains tracking keys, so the next
 * request renders instead of redirecting again.
 */
export async function handleFunnelStart(request: Request, segment: string, deps: FunnelHandlerDeps): Promise<Response> {
  if (!deps.engineEnabled || !segmentOk(segment)) return plain(404, "Not Found");
  if (!deps.config) return plain(503, "This page is temporarily unavailable.", { "retry-after": "30" });

  const url = new URL(request.url);
  const entries = [...url.searchParams.entries()].filter(
    ([key]) => key !== FUNNEL_STARTED_MARKER && key !== "notice"
  );
  const cookieHeader = request.headers.get("cookie");
  const token = readCookieValue(cookieHeader, FUNNEL_SESSION_COOKIE);
  const caller = callerFrom(request, token);
  if (!caller) return plain(404, "Not Found");

  const fbc = readCookieValue(cookieHeader, "_fbc");
  const fbp = readCookieValue(cookieHeader, "_fbp");
  const referrer = request.headers.get("referer") ?? undefined;

  const result = await startSession(deps.config, caller, {
    ...(segment === DEFAULT_FUNNEL_SEGMENT ? {} : { funnelKey: segment }),
    landingPath: `/funnel/${segment}`,
    query: collectQuery(entries),
    cookies: { ...(fbc ? { fbc } : {}), ...(fbp ? { fbp } : {}) },
    ...(referrer ? { referrer } : {}),
  });

  if (result.kind === "ok") {
    const cookie = result.sessionToken
      ? {
          value: result.sessionToken,
          secure: isHttpsRequest(request.headers, url.protocol),
          maxAgeSeconds: maxAgeFrom(result.expiresAt, (deps.now ?? (() => new Date()))()),
        }
      : undefined;
    return seeOther(funnelPagePath(segment, { [FUNNEL_STARTED_MARKER]: "1" }), cookie);
  }
  if (result.kind === "not_found") return plain(404, "Not Found");
  if (result.kind === "rate_limited") {
    return plain(429, "Too many requests. Please wait a moment and try again.", {
      "retry-after": String(result.retryAfterSeconds),
    });
  }
  return plain(503, "This page is temporarily unavailable.", { "retry-after": "30" });
}

async function readForm(request: Request): Promise<URLSearchParams | null> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.startsWith("application/x-www-form-urlencoded")) return null;
  const length = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(length) && length > MAX_FORM_BYTES) return null;
  try {
    const text = await request.text();
    return text.length > MAX_FORM_BYTES ? null : new URLSearchParams(text);
  } catch {
    return null;
  }
}

function field(form: URLSearchParams, name: string, max = 200): string | undefined {
  const value = form.get(name);
  return value === null ? undefined : value.slice(0, max);
}

/**
 * POST /funnel/[segment]/{answer,back,submit}. Plain form posts that work
 * without JavaScript. Every outcome ends in a 303 back to the clean page; the
 * page renders any validation message from the session, so a refresh never
 * re-posts and the URL never carries answers.
 */
export async function handleFunnelMutation(
  request: Request,
  segment: string,
  kind: MutationKind,
  deps: FunnelHandlerDeps
): Promise<Response> {
  if (!deps.engineEnabled || !segmentOk(segment)) return plain(404, "Not Found");
  if (!isSameOriginPost(request.headers)) return plain(403, "Forbidden");
  if (!deps.config) return plain(503, "This page is temporarily unavailable.", { "retry-after": "30" });

  const token = readCookieValue(request.headers.get("cookie"), FUNNEL_SESSION_COOKIE);
  const caller = callerFrom(request, token);
  if (!caller) return plain(404, "Not Found");
  if (!token) return seeOther(startPathFor(segment));

  const form = await readForm(request);
  if (!form) return plain(415, "Unsupported request");

  const stepKey = field(form, "stepKey", 64);
  const revision = Number(field(form, "revision", 12));
  if (!stepKey || !Number.isInteger(revision) || revision < 0) return seeOther(funnelPagePath(segment));

  let result: EngineResult;
  if (kind === "back") {
    result = await goBack(deps.config, caller, { stepKey, revision });
  } else if (kind === "submit") {
    result = await submitConsent(deps.config, caller, {
      stepKey,
      revision,
      consent: {
        accepted: form.get("accepted") === "on" || form.get("accepted") === "true",
        disclosureVersionKey: field(form, "disclosureVersionKey", 128) ?? "",
        disclosureTextHash: field(form, "disclosureTextHash", 128) ?? "",
      },
      honeypot: field(form, "website", 200) ?? "",
    });
  } else if (field(form, "kind", 16) === "contact") {
    const contact: Record<string, string> = {};
    for (const name of CONTACT_FIELDS) contact[name] = field(form, name, 200) ?? "";
    result = await submitAnswer(deps.config, caller, { stepKey, revision, contact });
  } else {
    result = await submitAnswer(deps.config, caller, { stepKey, revision, value: field(form, "value", 64) ?? "" });
  }

  if (result.kind === "gone") return seeOther(startPathFor(segment));
  const failure = failureResponse(result, segment);
  if (failure) return failure;
  return seeOther(funnelPagePath(segment));
}

export { getCurrent };
