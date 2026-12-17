import { LandingContentEditor } from "@/components/marketing/landing-content-editor";
import {
  publishLandingContentAction,
  reloadLandingContentAction,
  rollbackLandingContentAction,
  saveLandingContentDraftAction,
} from "@/app/actions/landing-content";
import { requireAdminCocAdminSession, requireAdminCocSession } from "@/lib/admin-coc-session-guard";
import { loadLandingEditorDocument } from "@/lib/landing-content/api";

export const dynamic = "force-dynamic";

export default async function LandingContentPage() {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  const loaded = await loadLandingEditorDocument();
  if (!loaded.ok) {
    return (
      <div className="rounded-xl border border-border bg-card p-6">
        <h2 className="text-lg font-semibold">Landing content is unavailable</h2>
        <p className="mt-2 max-w-xl text-sm text-muted-foreground">{loaded.message}</p>
      </div>
    );
  }
  return (
    <LandingContentEditor
      initial={loaded.document}
      saveDraft={saveLandingContentDraftAction}
      publish={publishLandingContentAction}
      rollback={rollbackLandingContentAction}
      reload={reloadLandingContentAction}
    />
  );
}
