import { validateAgedVetLandingContent, type AgedVetLandingContent } from "@sa360/shared";

/**
 * Public `/get-started` keeps the built-in copy until this is the exact string true.
 * The editor can still store a published revision while this is unset.
 */
export function isLandingContentPublishedEnabled(
  env: { SA360_LANDING_CONTENT_PUBLISHED_ENABLED?: string } = {
    SA360_LANDING_CONTENT_PUBLISHED_ENABLED: process.env.SA360_LANDING_CONTENT_PUBLISHED_ENABLED,
  }
): boolean {
  return env.SA360_LANDING_CONTENT_PUBLISHED_ENABLED?.trim() === "true";
}

export function publicLandingContent(input: {
  enabled: boolean;
  content: unknown;
}): AgedVetLandingContent | null {
  if (!input.enabled || input.content == null) return null;
  const validated = validateAgedVetLandingContent(input.content);
  return validated.ok ? validated.content : null;
}
