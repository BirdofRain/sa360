import { requireAdminCocAdminSession, requireAdminCocSession } from "@/lib/admin-coc-session-guard";
import { LandingPreviewFrame } from "@/components/marketing/landing-preview-frame";

export const dynamic = "force-dynamic";

export default async function LandingPreviewPage() {
  await requireAdminCocSession();
  await requireAdminCocAdminSession();
  return <LandingPreviewFrame />;
}
