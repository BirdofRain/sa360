import { createHash } from "node:crypto";

import type { FunnelBrandConfig, FunnelConfig } from "../config/funnel-config.schema.js";

export type RenderedDisclosure = {
  text: string;
  versionKey: string;
  textHash: string;
  sellerNames: string[];
  submitButtonLabel: string;
};

function joinSellers(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, and ${names[names.length - 1]}`;
}

/**
 * Renders the exact disclosure text shown to the visitor and hashes it, so the
 * submit step can prove which wording was displayed (Phase 0 section 6.9).
 * Wording is supplied by compliance; engineering stores and versions it.
 */
export function renderDisclosure(config: FunnelConfig, brand: FunnelBrandConfig): RenderedDisclosure {
  const text = config.consent.disclosureTemplate
    .replaceAll("{{brand}}", brand.displayName)
    .replaceAll("{{legalEntity}}", brand.legalEntityName)
    .replaceAll("{{sellers}}", joinSellers(config.consent.sellerNames));
  return {
    text,
    versionKey: config.consent.disclosureVersionKey,
    textHash: createHash("sha256").update(text, "utf8").digest("hex"),
    sellerNames: [...config.consent.sellerNames],
    submitButtonLabel: config.consent.submitButtonLabel,
  };
}
