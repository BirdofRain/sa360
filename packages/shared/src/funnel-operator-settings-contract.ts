export const FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION = "lal_funnel_operator_settings_v1" as const;

export const FUNNEL_SCHEDULING_URL_MAX_LENGTH = 2048;
export const FUNNEL_CTA_LABEL_MAX_LENGTH = 120;

export type FunnelOperatorSettingsPublishedDto = {
  contractVersion: typeof FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION;
  sourceFunnelId: string;
  parentUrlKey: string | null;
  providerFunnelId: string | null;
  configVersion: number;
  schedulingUrl: string | null;
  ctaEnabled: boolean;
  ctaLabel: string | null;
  /** True when no published scheduling URL exists; the site should keep its legacy embed. */
  fallback: boolean;
  publishedAt: string | null;
};

export type FunnelOperatorSettingsAdminDto = {
  contractVersion: typeof FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION;
  sourceFunnelId: string;
  revision: number;
  configVersion: number;
  draft: {
    schedulingUrl: string | null;
    ctaEnabled: boolean;
    ctaLabel: string | null;
  };
  published: {
    schedulingUrl: string | null;
    ctaEnabled: boolean;
    ctaLabel: string | null;
    publishedAt: string | null;
  };
  preview: {
    schedulingHost: string | null;
    schedulingPathPrefix: string | null;
  };
};