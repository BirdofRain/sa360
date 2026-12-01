import "server-only";

import type { NativeFunnelContent, NativeFunnelView } from "@sa360/shared";

import { adminRequestJson } from "@/lib/admin-api/server";

import {
  nativeFunnelError,
  parseNativeFunnelList,
  parseNativeFunnelView,
  type NativeFunnelFailure,
} from "./document.ts";

const BASE = "/admin/v1/native-funnels";

export type NativeFunnelResult = { ok: true; funnel: NativeFunnelView } | NativeFunnelFailure;
export type NativeFunnelListResult =
  | { ok: true; funnels: NativeFunnelView[] }
  | NativeFunnelFailure;

function funnelPath(sourceFunnelId: string, suffix = ""): string {
  return `${BASE}/${encodeURIComponent(sourceFunnelId)}${suffix}`;
}

async function readFunnel(
  method: "GET" | "POST" | "PUT",
  path: string,
  body?: unknown
): Promise<NativeFunnelResult> {
  const result = await adminRequestJson<unknown>(method, path, body);
  if (!result.ok) return nativeFunnelError(result.status, safeBody(result.body));
  const funnel = parseNativeFunnelView(result.data);
  if (!funnel) return { ok: false, message: "That funnel could not be read." };
  return { ok: true, funnel };
}

export async function listNativeFunnels(
  options: { includeArchived?: boolean } = {}
): Promise<NativeFunnelListResult> {
  const query = options.includeArchived ? "?includeArchived=true" : "";
  const result = await adminRequestJson<unknown>("GET", `${BASE}${query}`);
  if (!result.ok) return nativeFunnelError(result.status, safeBody(result.body));
  const funnels = parseNativeFunnelList(result.data);
  if (!funnels) return { ok: false, message: "Native funnels could not be read." };
  return { ok: true, funnels };
}

export function readNativeFunnel(sourceFunnelId: string): Promise<NativeFunnelResult> {
  return readFunnel("GET", funnelPath(sourceFunnelId));
}

export function createNativeFunnel(input: {
  name: string;
  slug: string;
  templateKey: string;
}): Promise<NativeFunnelResult> {
  return readFunnel("POST", BASE, input);
}

export function duplicateNativeFunnel(
  sourceFunnelId: string,
  input: { requestedSlug?: string | null; requestedName?: string | null } = {}
): Promise<NativeFunnelResult> {
  return readFunnel("POST", funnelPath(sourceFunnelId, "/duplicate"), input);
}

export function renameNativeFunnel(
  sourceFunnelId: string,
  input: { expectedRevision: number; name: string }
): Promise<NativeFunnelResult> {
  return readFunnel("POST", funnelPath(sourceFunnelId, "/rename"), input);
}

export function saveNativeFunnelDraft(
  sourceFunnelId: string,
  input: { expectedRevision: number; content: NativeFunnelContent; note?: string | null }
): Promise<NativeFunnelResult> {
  return readFunnel("PUT", funnelPath(sourceFunnelId, "/draft"), input);
}

export function publishNativeFunnel(
  sourceFunnelId: string,
  input: { expectedRevision: number; note?: string | null }
): Promise<NativeFunnelResult> {
  return readFunnel("POST", funnelPath(sourceFunnelId, "/publish"), input);
}

export function restoreNativeFunnelRevision(
  sourceFunnelId: string,
  input: { expectedRevision: number; revisionNumber: number; note?: string | null }
): Promise<NativeFunnelResult> {
  return readFunnel("POST", funnelPath(sourceFunnelId, "/restore"), input);
}

export function archiveNativeFunnel(
  sourceFunnelId: string,
  input: { expectedRevision: number }
): Promise<NativeFunnelResult> {
  return readFunnel("POST", funnelPath(sourceFunnelId, "/archive"), input);
}

/** The admin client returns a string body on failure; JSON when the API sent JSON. */
function safeBody(body: unknown): unknown {
  if (typeof body !== "string") return body;
  try {
    return JSON.parse(body);
  } catch {
    return { error: body };
  }
}
