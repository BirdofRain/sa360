import { AgedVetLanding } from "@/components/public-site/aged-vet-landing";
import { loadPublishedLandingForPublicPage } from "@/lib/public-site/load-published-landing";

export const dynamic = "force-dynamic";

export default async function GetStartedPage() {
  const content = await loadPublishedLandingForPublicPage();
  return <AgedVetLanding content={content ?? undefined} />;
}
