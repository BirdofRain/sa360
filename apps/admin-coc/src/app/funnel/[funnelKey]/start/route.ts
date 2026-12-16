import { readEngineConfig } from "@/lib/public-funnel/funnel-engine-client";
import { isFunnelEngineEnabled } from "@/lib/public-funnel/funnel-hosts";
import { handleFunnelStart } from "@/lib/public-funnel/funnel-route-handlers";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ funnelKey: string }> }) {
  const { funnelKey } = await context.params;
  return handleFunnelStart(request, funnelKey, {
    config: readEngineConfig(),
    engineEnabled: isFunnelEngineEnabled(),
  });
}
