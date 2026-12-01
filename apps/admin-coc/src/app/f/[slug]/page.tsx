import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { NativeFunnelSurface } from "@/components/public-site/native-funnel-surface";
import { loadPublishedNativeFunnel } from "@/lib/public-site/load-published-native-funnel";

/**
 * Public native funnel route.
 *
 * Dark unless SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED is exactly "true".
 * A draft, an archived funnel, an unknown slug, and a dark flag all render the
 * same 404. `/get-started` is untouched by this route.
 *
 * The page is `noindex` for now: the marketing host for native funnels is still
 * an open decision, so nothing here should be indexed under whichever hostname
 * the deployment happens to serve.
 */

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function NativeFunnelPublicPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const funnel = await loadPublishedNativeFunnel(slug);
  if (!funnel) notFound();
  return (
    <div className="min-h-screen bg-[#f8f7ff]">
      <NativeFunnelSurface content={funnel.content} templateKey={funnel.templateKey} />
    </div>
  );
}
