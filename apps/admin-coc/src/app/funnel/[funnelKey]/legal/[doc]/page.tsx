import { notFound } from "next/navigation";

import { isFunnelEngineEnabled } from "@/lib/public-funnel/funnel-hosts";

export const dynamic = "force-dynamic";

const DOCS = {
  privacy: {
    title: "Privacy policy (synthetic placeholder)",
    body: "This placeholder stands in for an approved privacy policy. It contains no legal commitments. No information entered into the proof of concept is stored outside this local session or sent to any third party.",
  },
  terms: {
    title: "Terms of use (synthetic placeholder)",
    body: "This placeholder stands in for approved terms of use. It contains no legal commitments. The proof of concept does not create real quotes, leads, or offers.",
  },
} as const;

export default async function FunnelLegalPage({ params }: { params: Promise<{ funnelKey: string; doc: string }> }) {
  if (!isFunnelEngineEnabled()) notFound();
  const { doc } = await params;
  const entry = doc === "privacy" || doc === "terms" ? DOCS[doc] : undefined;
  if (!entry) notFound();
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <h1 className="text-2xl font-semibold text-slate-900">{entry.title}</h1>
      <p className="mt-4 text-base text-slate-700">{entry.body}</p>
    </main>
  );
}
