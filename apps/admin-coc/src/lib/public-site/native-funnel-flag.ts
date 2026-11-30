import {
  NATIVE_FUNNEL_PUBLIC_RENDERING_FLAG,
  nativeFunnelPublicRenderingEnabled,
} from "@sa360/shared";

/**
 * Public `/f/{slug}` rendering stays dark until this is the exact string true.
 *
 * The operator drafts flag is deliberately a different switch: staff can build
 * and publish a revision while nothing is reachable from the internet. The
 * environment read is defaulted inside this module — the same shape
 * `isPublicMarketingHost` uses — so the route gate can call it without
 * threading the value through `middleware.ts`.
 */
export function isNativeFunnelPublicRenderingEnabled(
  envRaw: string | undefined = process.env[NATIVE_FUNNEL_PUBLIC_RENDERING_FLAG]
): boolean {
  return nativeFunnelPublicRenderingEnabled(envRaw);
}
