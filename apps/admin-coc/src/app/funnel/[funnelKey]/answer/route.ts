import { readEngineConfig } from "@/lib/public-funnel/funnel-engine-client";
import { isFunnelEngineEnabled } from "@/lib/public-funnel/funnel-hosts";
import { handleFunnelMutation } from "@/lib/public-funnel/funnel-route-handlers";

export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ funnelKey: string }> }) {
  const { funnelKey } = await context.params;
  return handleFunnelMutation(request, funnelKey, "answer", {
    config: readEngineConfig(),
    engineEnabled: isFunnelEngineEnabled(),
  });
}
