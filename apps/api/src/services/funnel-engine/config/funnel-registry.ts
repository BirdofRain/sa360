import { createHash } from "node:crypto";

import {
  funnelBrandSchema,
  funnelDefinitionSchema,
  type FunnelBrandConfig,
  type FunnelConfig,
  type FunnelDefinition,
  type FunnelVersion,
} from "./funnel-config.schema.js";
import { assertValidFunnelConfig } from "./funnel-config.validate.js";
import {
  SYNTHETIC_BRAND,
  SYNTHETIC_DEFINITION,
  SYNTHETIC_FEX_CONFIG_V1,
  SYNTHETIC_FUNNEL_VERSION,
} from "./fixtures/fex-poc.v1.js";

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function hashFunnelConfig(config: FunnelConfig): string {
  return createHash("sha256").update(canonicalJson(config), "utf8").digest("hex");
}

export type RegisteredFunnel = {
  definition: FunnelDefinition;
  brand: FunnelBrandConfig;
  /** Published versions by number. A session pins one of these. */
  versions: Map<number, FunnelVersion>;
};

export type FunnelRegistry = {
  getFunnel(funnelKey: string): RegisteredFunnel | null;
  getVersion(funnelKey: string, version: number): FunnelVersion | null;
  latestPublished(funnelKey: string): FunnelVersion | null;
  /** Resolves a normalized request host to its active brand domain. */
  resolveHost(host: string): { brand: FunnelBrandConfig; defaultFunnelKey: string } | null;
};

export type FunnelRegistryEntry = {
  definition: unknown;
  brand: unknown;
  versions: Array<{ version: number; config: unknown }>;
};

/** Builds a registry, validating every config at load. Throws on any invalid input. */
export function buildFunnelRegistry(entries: FunnelRegistryEntry[]): FunnelRegistry {
  const funnels = new Map<string, RegisteredFunnel>();
  const brands = new Map<string, FunnelBrandConfig>();

  for (const entry of entries) {
    const definition = funnelDefinitionSchema.parse(entry.definition);
    const brand = funnelBrandSchema.parse(entry.brand);
    if (definition.brandKey !== brand.brandKey) {
      throw new Error(`Funnel "${definition.funnelKey}" brand mismatch`);
    }
    const existing = brands.get(brand.brandKey);
    if (existing && JSON.stringify(existing) !== JSON.stringify(brand)) {
      throw new Error(`Conflicting definitions for brand "${brand.brandKey}"`);
    }
    brands.set(brand.brandKey, brand);

    const versions = new Map<number, FunnelVersion>();
    for (const item of entry.versions) {
      const config = assertValidFunnelConfig(item.config);
      versions.set(item.version, {
        funnelKey: definition.funnelKey,
        version: item.version,
        status: "published",
        configHash: hashFunnelConfig(config),
        config,
      });
    }
    if (definition.publishedVersion !== null && !versions.has(definition.publishedVersion)) {
      throw new Error(`Funnel "${definition.funnelKey}" publishedVersion has no config`);
    }
    if (funnels.has(definition.funnelKey)) {
      throw new Error(`Duplicate funnel "${definition.funnelKey}"`);
    }
    funnels.set(definition.funnelKey, { definition, brand, versions });
  }

  for (const brand of brands.values()) {
    for (const domain of brand.domains) {
      const target = funnels.get(domain.defaultFunnelKey);
      if (!target || target.definition.brandKey !== brand.brandKey) {
        throw new Error(`Domain "${domain.hostname}" defaults to an unknown or foreign funnel`);
      }
    }
  }

  return {
    getFunnel: (funnelKey) => funnels.get(funnelKey) ?? null,
    getVersion: (funnelKey, version) => funnels.get(funnelKey)?.versions.get(version) ?? null,
    latestPublished(funnelKey) {
      const funnel = funnels.get(funnelKey);
      if (!funnel || funnel.definition.status !== "active" || funnel.definition.publishedVersion === null) {
        return null;
      }
      return funnel.versions.get(funnel.definition.publishedVersion) ?? null;
    },
    resolveHost(host) {
      for (const brand of brands.values()) {
        const domain = brand.domains.find((d) => d.status === "active" && d.hostname === host);
        if (domain) return { brand, defaultFunnelKey: domain.defaultFunnelKey };
      }
      return null;
    },
  };
}

let cachedSyntheticRegistry: FunnelRegistry | null = null;

/** The only registry in Phase 1: one synthetic brand, one synthetic funnel. */
export function getSyntheticFunnelRegistry(): FunnelRegistry {
  cachedSyntheticRegistry ??= buildFunnelRegistry([
    {
      definition: SYNTHETIC_DEFINITION,
      brand: SYNTHETIC_BRAND,
      versions: [{ version: SYNTHETIC_FUNNEL_VERSION, config: SYNTHETIC_FEX_CONFIG_V1 }],
    },
  ]);
  return cachedSyntheticRegistry;
}
