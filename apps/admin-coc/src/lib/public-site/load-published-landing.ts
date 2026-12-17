import "server-only";

import { executeAuthorizedAdminApiRequest } from "@/lib/admin-api/server";

import { isLandingContentPublishedEnabled, publicLandingContent } from "./landing-content-flag.ts";

/**
 * Server-only read of the published landing document.
 * Drafts are not requested. A missing API, a bad payload, or the flag being
 * off all fall back to the built-in page.
 */
export async function loadPublishedLandingForPublicPage(): Promise<ReturnType<typeof publicLandingContent>> {
  if (!isLandingContentPublishedEnabled()) return null;
  const result = await executeAuthorizedAdminApiRequest<{ ok?: boolean; content?: unknown }>(
    "GET",
    "/admin/v1/marketing/landing-pages/aged-vet-leads/published"
  );
  if (!result.ok || result.data.ok === false) return null;
  return publicLandingContent({ enabled: true, content: result.data.content });
}
