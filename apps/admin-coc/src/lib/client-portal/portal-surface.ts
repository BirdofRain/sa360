/** Customer portal root. Staff preview rebases links onto its own base. */
export const CUSTOMER_PORTAL_ROOT = "/portal";

export function normalizePortalSurfaceBase(basePath: string | undefined): string {
  const raw = (basePath ?? CUSTOMER_PORTAL_ROOT).trim();
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") || raw.includes("..")) {
    return CUSTOMER_PORTAL_ROOT;
  }
  return raw.replace(/\/$/, "") || CUSTOMER_PORTAL_ROOT;
}

/** Keep a customer href on the same surface. External and API hrefs stay put. */
export function portalSurfacePath(basePath: string | undefined, portalPath: string): string {
  const base = normalizePortalSurfaceBase(basePath);
  if (base === CUSTOMER_PORTAL_ROOT) return portalPath;
  if (portalPath === CUSTOMER_PORTAL_ROOT) return base;
  if (portalPath.startsWith(`${CUSTOMER_PORTAL_ROOT}/`) || portalPath.startsWith(`${CUSTOMER_PORTAL_ROOT}?`)) {
    return `${base}${portalPath.slice(CUSTOMER_PORTAL_ROOT.length)}`;
  }
  return portalPath;
}

export function teamPortalPreviewBase(clientAccountId: string): string {
  return `/team-workspace/${encodeURIComponent(clientAccountId)}/portal-preview`;
}

export function teamPortalPreviewExit(clientAccountId: string): string {
  return `/team-workspace/${encodeURIComponent(clientAccountId)}`;
}

/** Ordering and downloads are not actions in a read-only preview. */
export function portalSurfaceAllowsAction(href: string, readOnly: boolean): boolean {
  if (!readOnly) return true;
  return !href.startsWith("/api/") && !href.includes("/orders/new");
}
