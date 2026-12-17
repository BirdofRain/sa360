"use client";

import { useEffect, useState } from "react";
import { AGED_VET_LANDING_DEFAULTS, validateAgedVetLandingContent, type AgedVetLandingContent } from "@sa360/shared";

import { AgedVetLanding } from "@/components/public-site/aged-vet-landing";
import { readLandingPreview } from "@/lib/landing-content/preview-storage";

export function LandingPreviewFrame() {
  const [content, setContent] = useState<AgedVetLandingContent>(AGED_VET_LANDING_DEFAULTS);
  const [rejected, setRejected] = useState(false);

  useEffect(() => {
    const stored = readLandingPreview();
    if (stored == null) return;
    const validated = validateAgedVetLandingContent(stored);
    if (!validated.ok) {
      setRejected(true);
      setContent(AGED_VET_LANDING_DEFAULTS);
      return;
    }
    setRejected(false);
    setContent(validated.content);
  }, []);

  return (
    <div className="min-h-dvh bg-[#071422]">
      {rejected ? (
        <p role="alert" className="bg-[#3a2416] px-4 py-3 text-sm text-[#f8e7b0]">
          This preview was rejected because it is not plain text. Showing the built-in page.
        </p>
      ) : null}
      <AgedVetLanding content={content} />
    </div>
  );
}
