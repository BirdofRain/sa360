import { MarketingOperatorHome } from "@/components/marketing/marketing-operator-home";
import { requireMarketingOperatorAccess } from "@/lib/admin-coc-session-guard";
import { marketingOperatorPublishEnabled } from "@sa360/shared/marketing-operator-access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Marketing" };

export default async function MarketingPage() {
  await requireMarketingOperatorAccess();
  return <MarketingOperatorHome publishEnabled={marketingOperatorPublishEnabled()} />;
}
