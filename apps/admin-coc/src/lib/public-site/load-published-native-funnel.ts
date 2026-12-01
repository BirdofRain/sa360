import "server-only";

import { normalizeNativeFunnelSlug } from "@sa360/shared";

import { getSa360PublicApiBaseUrl } from "@/lib/sa360-public-api-base-url";

import { isNativeFunnelPublicRenderingEnabled } from "./native-funnel-flag.ts";
import {
  parsePublishedNativeFunnel,
  type PublishedNativeFunnel,
} from "./published-native-funnel-payload.ts";

/**
 * Server-only read of one published native funnel.
 *
 * Only the immutable published revision is requested; there is no draft
 * parameter to pass. The flag is checked before anything is fetched, so with
 * public rendering off this makes no request at all.
 */
export async function loadPublishedNativeFunnel(
  slug: string,
  fetchImpl: typeof fetch = fetch
): Promise<PublishedNativeFunnel | null> {
  if (!isNativeFunnelPublicRenderingEnabled()) return null;
  const normalized = normalizeNativeFunnelSlug(slug);
  if (!normalized.ok) return null;
  const baseUrl = getSa360PublicApiBaseUrl();
  if (!baseUrl) return null;

  let payload: unknown;
  try {
    const response = await fetchImpl(
      `${baseUrl}/public/v1/native-funnels/${encodeURIComponent(normalized.slug)}`,
      { cache: "no-store", headers: { accept: "application/json" } }
    );
    if (!response.ok) return null;
    payload = await response.json();
  } catch {
    return null;
  }
  return parsePublishedNativeFunnel(payload);
}

export type { PublishedNativeFunnel };
