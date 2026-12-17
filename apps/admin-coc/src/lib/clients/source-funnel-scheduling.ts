import type { FunnelOperatorSettingsAdminDto } from "@sa360/shared";

export type SourceFunnelSchedulingSettingsResponse = {
  ok: true;
  settings: FunnelOperatorSettingsAdminDto;
};

export type SourceFunnelSchedulingMutationResponse = SourceFunnelSchedulingSettingsResponse;

export type SourceFunnelSchedulingFailure = { ok: false; error: string };