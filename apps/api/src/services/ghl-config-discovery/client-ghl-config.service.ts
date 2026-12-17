import type { ClientGhlDestination, Prisma } from "@prisma/client";
import type { RoutingRuleGhlConfigBody } from "../../schemas/ghl-config.schema.js";
import {
  findClientAccountById,
  upsertClientGhlDestination,
} from "../../repositories/client-account.repository.js";
import {
  findGhlLocationConnectionByLocationId,
  listGhlLocationConnections,
} from "../../repositories/ghl-location-connection.repository.js";
import { presentClientGhlDestination } from "../client-onboarding.present.js";
import type { ClientGhlDestinationDto } from "../client-onboarding.present.js";
import {
  destinationInputFromGhlDestination,
  evaluateDestinationReadiness,
  type DestinationReadinessAssessment,
} from "../destination-readiness.service.js";
import { presentGhlLocationConnection } from "../ghl-oauth/ghl-connection.present.js";
import type { GhlLocationConnectionItem } from "../ghl-oauth/ghl-connection.present.js";
import {
  buildDestinationUpsertData,
  checkClientGhlLocationMismatch,
  ghlStatusFromConnection,
  trimOrNull,
} from "./client-ghl-destination-upsert.js";
import {
  buildMergedSa360FieldMapForGhlConfigSave,
  buildMergedSa360OptionMapForGhlConfigSave,
} from "./routing-rule-ghl-config.service.js";
import { buildFieldMappingSaveReport } from "../sa360-custom-field-mapping.service.js";
import type { GhlDiscoveredCustomField } from "./ghl-config-discovery.types.js";
import { logger } from "../../lib/logger.js";
import { isPersistedLiveDestination } from "../ghl-destination-authorization.js";
import { discoverGhlLocationConfig } from "./ghl-config-discovery.service.js";
import { mergeDiscoveredSourceFieldAssignments } from "./ghl-source-field-auto-mapping.js";
import { lalAiBot1VetSavePatch } from "../ghl-delivery-adapter/lal-ai-bot1-vet-snapshot.js";
import {
  informationalDiscoverySummary,
  readInformationalGhlLocationSnapshot,
  withCurrentOperationalSnapshot,
  type GhlOperationalSaveDeps,
} from "./ghl-operational-snapshot.js";
import type { GhlDiscoveredLocation, GhlDiscoveredUser, GhlDiscoveredWorkflow } from "./ghl-config-discovery.types.js";

export type ClientDeliveryConfigSummary = {
  clientAccountId: string;
  clientDisplayName: string;
  locationId: string | null;
  locationName: string | null;
  connection: GhlLocationConnectionItem | null;
  ghlDestination: ClientGhlDestinationDto | null;
  destinationReadiness: DestinationReadinessAssessment | null;
  /**
   * Persisted authorization to deliver live (`isPersistedLiveDestination`).
   * Separate from configuration readiness. Reading it changes nothing.
   */
  liveAuthorized: boolean;
  locationMismatch: boolean;
  issueCodes: string[];
  discoverySummary: Record<string, unknown> | null;
};

export type SaveClientGhlConfigResult =
  | {
      ghlDestination: ClientGhlDestinationDto;
      destinationReadiness: DestinationReadinessAssessment;
      fieldMapping: ReturnType<typeof buildFieldMappingSaveReport>;
    }
  | { notFound: true }
  | {
      error: string;
      code:
        | "LOCATION_MISMATCH"
        | "NOT_CONNECTED"
        | "VALIDATION"
        | "LAL_WEBFORM_NOT_FOUND"
        | "SNAPSHOT_MISSING"
        | "SNAPSHOT_NOT_CURRENT"
        | "SNAPSHOT_EXPIRED"
        | "SNAPSHOT_FUTURE"
        | "SNAPSHOT_WRONG_LOCATION"
        | "SNAPSHOT_BUSY";
    };

function resolveLocationId(
  queryLocationId: string | undefined,
  clientConnections: Awaited<ReturnType<typeof listGhlLocationConnections>>,
  dest: ClientGhlDestination | null | undefined
): string | null {
  const fromQuery = trimOrNull(queryLocationId);
  if (fromQuery) return fromQuery;
  const linked = clientConnections.find((c) => c.clientAccountId)?.locationId;
  if (linked) return linked;
  return trimOrNull(dest?.destinationSubaccountIdGhl);
}

export async function getClientDeliveryConfigSummary(
  clientAccountId: string,
  queryLocationId?: string
): Promise<ClientDeliveryConfigSummary | { notFound: true }> {
  const client = await findClientAccountById(clientAccountId.trim());
  if (!client) return { notFound: true };

  const connections = await listGhlLocationConnections({
    clientAccountId: client.clientAccountId,
    limit: 20,
  });
  const dest = client.ghlDestination;
  const locationId = resolveLocationId(queryLocationId, connections, dest);

  let connection: GhlLocationConnectionItem | null = null;
  if (locationId) {
    const row = await findGhlLocationConnectionByLocationId(locationId);
    if (row) {
      connection = presentGhlLocationConnection(row);
    }
  } else if (connections[0]) {
    connection = presentGhlLocationConnection(connections[0]);
  }

  const locationMismatch =
    Boolean(locationId && dest?.destinationSubaccountIdGhl) &&
    dest!.destinationSubaccountIdGhl !== locationId;

  const issueCodes: string[] = [];
  if (!locationId) issueCodes.push("location_unlinked");
  if (connection?.connectionStatus === "revoked") issueCodes.push("oauth_revoked");
  if (connection && !connection.lastProbeAt && connection.connectionStatus === "connected") {
    issueCodes.push("probe_required");
  }
  if (locationMismatch) issueCodes.push("location_mismatch");

  const discoverySummary = locationId
    ? informationalDiscoverySummary(await readInformationalGhlLocationSnapshot(locationId))
    : null;

  const destinationReadiness = dest
    ? evaluateDestinationReadiness(
        destinationInputFromGhlDestination(
          client,
          dest,
          connection
            ? {
                connectionStatus: connection.connectionStatus,
                lastProbeAt: connection.lastProbeAt ? new Date(connection.lastProbeAt) : null,
                lastError: connection.lastError,
              }
            : null
        )
      )
    : locationId
      ? evaluateDestinationReadiness({
          clientAccountId: client.clientAccountId,
          clientDisplayName: client.clientDisplayName,
          destinationSubaccountIdGhl: locationId,
          connectionStatus: connection?.connectionStatus ?? null,
          lastProbeAt: connection?.lastProbeAt ?? null,
          lastError: connection?.lastError ?? null,
        })
      : null;

  return {
    clientAccountId: client.clientAccountId,
    clientDisplayName: client.clientDisplayName,
    locationId,
    locationName: dest?.locationName ?? connection?.locationName ?? null,
    connection,
    ghlDestination: dest ? presentClientGhlDestination(dest) : null,
    destinationReadiness,
    liveAuthorized: isPersistedLiveDestination(dest, locationId),
    locationMismatch,
    issueCodes: [...new Set([...issueCodes, ...(destinationReadiness?.issueCodes ?? [])])],
    discoverySummary,
  };
}

export async function saveClientGhlConfig(
  clientAccountId: string,
  body: RoutingRuleGhlConfigBody,
  deps: GhlOperationalSaveDeps = {}
): Promise<SaveClientGhlConfigResult> {
  const client = await findClientAccountById(clientAccountId.trim());
  if (!client) return { notFound: true };

  const locationId = body.locationId.trim();
  const existingDest = client.ghlDestination ?? null;
  const connection = await findGhlLocationConnectionByLocationId(locationId);

  if (!connection || connection.connectionStatus === "revoked") {
    return {
      error: "No connected GHL OAuth location for this locationId.",
      code: "NOT_CONNECTED",
    };
  }

  if (
    connection.clientAccountId &&
    connection.clientAccountId !== client.clientAccountId &&
    body.confirmLocationMismatch !== true
  ) {
    return {
      error: `This GHL location is linked to client ${connection.clientAccountId}, not ${client.clientAccountId}.`,
      code: "LOCATION_MISMATCH",
    };
  }

  const mismatch = checkClientGhlLocationMismatch(
    existingDest?.destinationSubaccountIdGhl,
    locationId,
    connection.clientAccountId ? locationId : null,
    body.confirmLocationMismatch
  );
  if (mismatch) return mismatch;

  const ghlStatus = ghlStatusFromConnection(connection.connectionStatus);
  const authorized = await withCurrentOperationalSnapshot(locationId, deps, async (tx, snap) => {
    await tx.$queryRaw`
      SELECT "id"
      FROM "ClientGhlDestination"
      WHERE "clientAccountId" = ${client.clientAccountId}
      FOR UPDATE
    `;
    const lockedDest = await tx.clientGhlDestination.findUnique({
      where: { clientAccountId: client.clientAccountId },
    });
    const lockedMismatch = checkClientGhlLocationMismatch(
      lockedDest?.destinationSubaccountIdGhl,
      locationId,
      connection.clientAccountId ? locationId : null,
      body.confirmLocationMismatch
    );
    if (lockedMismatch) return lockedMismatch;

    const snapFields = (snap.customFieldsJson as GhlDiscoveredCustomField[]) ?? [];
    const mergedFieldMap = buildMergedSa360FieldMapForGhlConfigSave({
      snapFields,
      discoveryCustomFields: body.discoveryCustomFields as GhlDiscoveredCustomField[] | undefined,
      existingDest: lockedDest,
      bodyMapJson: body.sa360CustomFieldIdMapJson,
    });
    const mergedOptionMap = buildMergedSa360OptionMapForGhlConfigSave({
      existingDest: lockedDest,
      bodyOptionMapJson: body.sa360CustomFieldOptionMapJson,
      locationId,
    });
    const fieldMappingReport = buildFieldMappingSaveReport(
      mergedFieldMap,
      body.customFieldStampRequired ?? lockedDest?.customFieldStampRequired ?? false
    );
    const location = snap.locationJson as GhlDiscoveredLocation | null;
    const lalPatch = lalAiBot1VetSavePatch({
      applyDemoRetarget: body.applyLalAiBot1WebformConfiguration === true,
      existingWorkflowId: lockedDest?.destinationWorkflowIdGhl,
      existingWorkflowTriggerMode: lockedDest?.workflowTriggerMode,
      existingAssignedUserId: lockedDest?.defaultAssignedUserIdGhl,
      requestedWorkflowId: body.destinationWorkflowIdGhl,
      requestedWorkflowTriggerMode: body.workflowTriggerMode,
      requestedAssignedUserId: body.defaultAssignedUserIdGhl,
      locationId,
      locationPrimaryUserId: location?.primaryUserId,
      workflows: (snap.workflowsJson as GhlDiscoveredWorkflow[] | null) ?? [],
      users: (snap.usersJson as GhlDiscoveredUser[] | null) ?? [],
      discoveredFields: snapFields,
      savedSourceAttributeMap: lockedDest?.sourceAttributeFieldMapJson,
      requestedSourceAttributeMap: body.sourceAttributeFieldMapJson,
      savedPolicy: lockedDest?.sourceEnrichmentPolicyJson,
      requestedPolicy: body.sourceEnrichmentPolicyJson,
    });
    if (!lalPatch.ok) return lalPatch;
    const lal = lalPatch.configuration;
    const configuredBody = lal.applied
      ? {
          ...body,
          destinationWorkflowIdGhl: lal.destinationWorkflowIdGhl,
          workflowTriggerMode: lal.workflowTriggerMode ?? body.workflowTriggerMode,
          defaultAssignedUserIdGhl: lal.defaultAssignedUserIdGhl ?? body.defaultAssignedUserIdGhl,
          sourceAttributeFieldMapJson: lal.sourceAttributeFieldMap,
          sourceEnrichmentPolicyJson: lal.sourceEnrichmentPolicy,
        }
      : body;
    const automaticSourceMap = body.sourceAttributeFieldMapJson === undefined
      ? mergeDiscoveredSourceFieldAssignments(
          snapFields,
          configuredBody.sourceAttributeFieldMapJson ?? lockedDest?.sourceAttributeFieldMapJson
        )
      : undefined;
    const effectiveBody = automaticSourceMap
      ? { ...configuredBody, sourceAttributeFieldMapJson: automaticSourceMap }
      : configuredBody;

    const upserted = await upsertClientGhlDestination(
      client.clientAccountId,
      buildDestinationUpsertData(
        locationId,
        lockedDest,
        effectiveBody,
        mergedFieldMap,
        mergedOptionMap,
        ghlStatus,
        snap.locationName ?? connection.locationName,
        lal.applied ? { opportunityCreationEnabled: false } : undefined
      ),
      tx
    );
    const connItem = presentGhlLocationConnection(connection);
    const destinationReadiness = evaluateDestinationReadiness(
      destinationInputFromGhlDestination(client, upserted, {
        connectionStatus: connItem.connectionStatus,
        lastProbeAt: connItem.lastProbeAt ? new Date(connItem.lastProbeAt) : null,
        lastError: connItem.lastError,
      })
    );
    return {
      ghlDestination: presentClientGhlDestination(upserted),
      destinationReadiness,
      fieldMapping: fieldMappingReport,
    };
  });
  if (!("ok" in authorized)) return authorized;
  return authorized.value;
}

/** Assign fields after a successful client-linked OAuth install or explicit linkage. */
export async function autoMapConnectedGhlDestination(
  clientAccountId: string,
  locationId: string,
  fetchImpl?: typeof fetch
): Promise<void> {
  try {
    const client = await findClientAccountById(clientAccountId);
    if (!client || (client.ghlDestination && client.ghlDestination.destinationSubaccountIdGhl !== locationId)) return;
    const stored = await readInformationalGhlLocationSnapshot(locationId);
    if (!stored.current) {
      const discovery = await discoverGhlLocationConfig({ locationId, refresh: true, fetchImpl });
      if (!discovery.ok) return;
    }

    await withCurrentOperationalSnapshot(locationId, {}, async (tx, snapshot) => {
      const connections = await tx.$queryRaw<{ locationName: string | null }[]>`
        SELECT "locationName"
        FROM "GhlLocationConnection"
        WHERE "locationId" = ${locationId}
          AND "clientAccountId" = ${clientAccountId}
          AND "connectionStatus" = 'connected'
        FOR UPDATE
      `;
      if (!connections[0]) return;

      const existing = await tx.clientGhlDestination.upsert({
        where: { clientAccountId },
        create: {
          clientAccountId,
          destinationSubaccountIdGhl: locationId,
          locationName: snapshot.locationName ?? connections[0].locationName,
          ghlConnectionStatus: ghlStatusFromConnection("connected"),
        },
        update: {},
      });
      // The row may have been created or edited by an operator during discovery.
      await tx.$queryRaw`
        SELECT "id" FROM "ClientGhlDestination" WHERE "id" = ${existing.id} FOR UPDATE
      `;
      const locked = await tx.clientGhlDestination.findUnique({ where: { id: existing.id } });
      if (locked?.destinationSubaccountIdGhl !== locationId) return;
      const fields = (snapshot.customFieldsJson as GhlDiscoveredCustomField[]) ?? [];
      const sourceMap = mergeDiscoveredSourceFieldAssignments(fields, locked.sourceAttributeFieldMapJson);
      if (sourceMap) {
        await tx.clientGhlDestination.update({
          where: { id: locked.id },
          data: { sourceAttributeFieldMapJson: sourceMap as Prisma.InputJsonValue },
        });
      }
    });
  } catch {
    logger.warn("ghl_destination_auto_mapping", {
      event: "assignment_failed",
      location_suffix: locationId.slice(-4),
    });
  }
}
