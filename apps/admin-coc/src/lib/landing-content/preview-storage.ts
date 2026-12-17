export const LANDING_PREVIEW_STORAGE_KEY = "sa360.landing-content.preview";

export function writeLandingPreview(content: unknown): void {
  if (typeof window === "undefined") return;
  window.sessionStorage.setItem(LANDING_PREVIEW_STORAGE_KEY, JSON.stringify(content));
}

export function readLandingPreview(): unknown {
  if (typeof window === "undefined") return null;
  const raw = window.sessionStorage.getItem(LANDING_PREVIEW_STORAGE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
