import {
  createNativeFunnelAction,
  duplicateNativeFunnelAction,
  listNativeFunnelsAction,
} from "@/app/actions/native-funnels";
import { NativeFunnelManager } from "@/components/marketing/native-funnel-manager";
import { requireAdminCocAdminSession, requireAdminCocSession } from "@/lib/admin-coc-session-guard";
import { listNativeFunnels } from "@/lib/native-funnels/api";

export const dynamic = "force-dynamic";

export default async function NativeFunnelsPage() {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const loaded = await listNativeFunnels();
  if (!loaded.ok) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <h2 className="text-lg font-semibold">Native funnels are unavailable</h2>
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">{loaded.message}</p>
      </div>
    );
  }
  return (
    <NativeFunnelManager
      initial={loaded.funnels}
      create={createNativeFunnelAction}
      duplicate={duplicateNativeFunnelAction}
      reload={listNativeFunnelsAction}
    />
  );
}
