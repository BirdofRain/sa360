import {
  archiveNativeFunnelAction,
  publishNativeFunnelAction,
  readNativeFunnelAction,
  renameNativeFunnelAction,
  restoreNativeFunnelRevisionAction,
  saveNativeFunnelDraftAction,
} from "@/app/actions/native-funnels";
import { NativeFunnelEditor } from "@/components/marketing/native-funnel-editor";
import { requireAdminCocAdminSession, requireAdminCocSession } from "@/lib/admin-coc-session-guard";
import { readNativeFunnel } from "@/lib/native-funnels/api";

export const dynamic = "force-dynamic";

export default async function NativeFunnelEditorPage({
  params,
}: {
  params: Promise<{ sourceFunnelId: string }>;
}) {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const { sourceFunnelId } = await params;
  const loaded = await readNativeFunnel(sourceFunnelId);
  if (!loaded.ok) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <h2 className="text-lg font-semibold">This native funnel is unavailable</h2>
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">{loaded.message}</p>
      </div>
    );
  }
  return (
    <NativeFunnelEditor
      initial={loaded.funnel}
      saveDraft={saveNativeFunnelDraftAction}
      publish={publishNativeFunnelAction}
      rename={renameNativeFunnelAction}
      restore={restoreNativeFunnelRevisionAction}
      archive={archiveNativeFunnelAction}
      reload={readNativeFunnelAction}
    />
  );
}
