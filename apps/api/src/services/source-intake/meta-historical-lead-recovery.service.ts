import { randomUUID } from "node:crypto";

import { prisma } from "../../lib/db.js";
import { getMetaWebhookConfig, type MetaPageTokenConfig } from "../../lib/meta-webhook.js";
import { redactMetaSecretText } from "../../lib/meta-token-encryption.js";
import { readFacebookId } from "./facebook-form-association.js";
import { isSettledCaptureOnlyFacebookEvent, isSettledZapierFacebookCapture } from "./facebook-capture-provenance.js";
import {
  buildMetaAppSecretProof,
  classifyMetaGraphResult,
  META_GRAPH_FETCH_TIMEOUT_MS,
  readMetaGraphError,
  type MetaGraphOutcome,
} from "./meta-lead-graph.service.js";
import { resolveMetaCapturePageToken, type MetaPageTokenDeps } from "./meta-page-token.service.js";
import {
  exchangeSystemUserPageToken,
  type SystemUserPageTokenExchange,
} from "./meta-system-user-page-token.js";
import {
  emptyHistoricalRecoveryCounts,
  historicalCanonicalLeadWhere,
  historicalFormKey,
  historicalRecoveryScopeKey,
  isMetaHistoricalLeadImportEnabled,
  isMetaHistoricalLeadRecoveryEnabled,
  META_FORM_LEAD_FIELD_LIST,
  META_HISTORICAL_LEAD_IMPORT_CONFIRMATION,
  META_HISTORICAL_RECOVERY_CHECKPOINT_VERSION,
  META_LEADGEN_FORM_FIELDS,
  type MetaHistoricalDiscoveredForm,
  type MetaHistoricalExistingKind,
  type MetaHistoricalFailureDetail,
  type MetaHistoricalRecoveryCheckpoint,
  type MetaHistoricalRecoveryCounts,
  type MetaHistoricalRecoveryScope,
} from "./meta-historical-lead-recovery.contract.js";

/**
 * Read-only, resumable Meta form and form-lead scan.
 * Default off. Does not call GET /{leadgen-id} and does not write source leads.
 * Import mode is only reachable through importHistoricalMetaLeads.
 */

const MAX_PAGES = 25;
const MAX_FORM_IDS = 2000;
const MAX_GRAPH_CALLS = 500;
const DEFAULT_GRAPH_CALLS = 40;
const MAX_CONCURRENCY = 4;
const DEFAULT_CONCURRENCY = 2;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const MAX_DIAGNOSTIC = 300;
const MAX_COMPLETED_FORMS = 5000;

type FetchLike = typeof fetch;

export type MetaHistoricalRecoveryMode = "preview" | "import";

export type MetaHistoricalLeadCandidate = {
  pageId: string;
  formId: string;
  formName: string | null;
  leadgenId: string;
  graphLead: Record<string, unknown>;
  createdTimeRaw: string;
  createdTimeIso: string;
  runId: string;
  now: Date;
};

export type MetaHistoricalCaptureOutcome =
  | { action: "imported"; sourceEventId: string }
  | { action: "existing"; kind: MetaHistoricalExistingKind };

export type MetaHistoricalRecoveryFailure = {
  ok: false;
  error:
    | "recovery_disabled"
    | "import_disabled"
    | "confirmation_required"
    | "invalid_scope"
    | "checkpoint_invalid"
    | "checkpoint_scope_mismatch";
  message: string;
};

export type MetaHistoricalRecoveryReport = {
  ok: true;
  contract: "sa360.meta_historical_lead_recovery.v1";
  mode: MetaHistoricalRecoveryMode;
  runId: string;
  graphApiVersion: string;
  scope: MetaHistoricalRecoveryScope;
  pagesRequested: number;
  pagesScanned: number;
  pageInProgress: string | null;
  formsDiscovered: number;
  formsScanned: number;
  formsNotFound: string[];
  observedCreatedTimeRange: { earliest: string | null; latest: string | null };
  requestedDateRange: { createdAfter: string | null; createdBefore: string | null };
  counts: MetaHistoricalRecoveryCounts;
  permissionFailures: MetaHistoricalFailureDetail[];
  inaccessibleForms: MetaHistoricalFailureDetail[];
  scan: { complete: boolean; reason: string | null; dateFilterMode: "graph" | "client" };
  importEligibility: {
    eligible: number;
    blockedByExisting: number;
    blockedByMissingTimestamp: number;
    blockedByDateRange: number;
    blockedByFormIdentity: number;
    importExecuted: boolean;
  };
  writes: {
    sourceLeadEventsCreated: number;
    clientsCreated: 0;
    sourceAssociationsCreated: 0;
    deliveryJobsEnqueued: 0;
  };
  checkpoint: MetaHistoricalRecoveryCheckpoint;
  progress: {
    stage: "forms" | "leads" | "complete";
    pagesFinished: number;
    formsDiscovered: number;
    formsCompleted: number;
    graphCallsThisRequest: number;
  };
};

export type RunHistoricalMetaLeadRecoveryInput = {
  mode: MetaHistoricalRecoveryMode;
  recoveryEnabled?: boolean;
  importEnabled?: boolean;
  confirmation?: string;
  pageIds?: string[];
  formIds?: string[] | null;
  createdAfter?: string | null;
  createdBefore?: string | null;
  checkpoint?: unknown;
  maxGraphCalls?: number;
  maxRetries?: number;
  concurrency?: number;
  graphPageSize?: number;
  runId?: string;
  now?: Date;
};

export type MetaHistoricalRecoveryDeps = MetaPageTokenDeps & {
  fetchImpl?: FetchLike;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  resolvePageTokenImpl?: typeof resolveMetaCapturePageToken;
  exchangeSystemUserPageTokenImpl?: typeof exchangeSystemUserPageToken;
  getPageTokenConfigImpl?: () => MetaPageTokenConfig & { appSecret: string | null; graphApiVersion: string };
  findExistingByLeadgenIdsImpl?: (ids: string[]) => Promise<Map<string, MetaHistoricalExistingKind>>;
  captureLeadImpl?: (lead: MetaHistoricalLeadCandidate) => Promise<MetaHistoricalCaptureOutcome>;
};

type PageToken =
  | { ok: true; accessToken: string }
  | { ok: false; retryable: boolean; diagnostic: string; graphCode: string | null };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

function failure(
  error: MetaHistoricalRecoveryFailure["error"],
  message: string
): MetaHistoricalRecoveryFailure {
  return { ok: false, error, message };
}

export function historicalRecoveryScopeError(input: {
  pageIds?: string[];
  formIds?: string[] | null;
  createdAfter?: string | null;
  createdBefore?: string | null;
}): MetaHistoricalRecoveryScope | MetaHistoricalRecoveryFailure {
  const rawPages = input.pageIds ?? [];
  if (rawPages.length < 1 || rawPages.length > MAX_PAGES) {
    return failure("invalid_scope", "pageIds must list 1 to 25 numeric Facebook Page ids.");
  }
  const pageIds: string[] = [];
  for (const pageId of rawPages) {
    const parsed = readFacebookId(pageId);
    if (!parsed.ok) return failure("invalid_scope", "Every pageId must be a numeric Facebook id.");
    if (!pageIds.includes(parsed.value)) pageIds.push(parsed.value);
  }
  let formIds: string[] | null = null;
  if (input.formIds != null) {
    if (input.formIds.length > MAX_FORM_IDS) {
      return failure("invalid_scope", "formIds cannot exceed 2000 ids.");
    }
    formIds = [];
    for (const formId of input.formIds) {
      const parsed = readFacebookId(formId);
      if (!parsed.ok) return failure("invalid_scope", "Every formId must be a numeric Facebook id.");
      if (!formIds.includes(parsed.value)) formIds.push(parsed.value);
    }
  }
  const createdAfter = input.createdAfter ?? null;
  const createdBefore = input.createdBefore ?? null;
  if (createdAfter != null && Number.isNaN(Date.parse(createdAfter))) {
    return failure("invalid_scope", "createdAfter must be a parseable timestamp.");
  }
  if (createdBefore != null && Number.isNaN(Date.parse(createdBefore))) {
    return failure("invalid_scope", "createdBefore must be a parseable timestamp.");
  }
  if (createdAfter && createdBefore && Date.parse(createdAfter) >= Date.parse(createdBefore)) {
    return failure("invalid_scope", "createdAfter must be earlier than createdBefore.");
  }
  return { pageIds, formIds, createdAfter, createdBefore };
}

function defaultPageTokenConfig(): MetaPageTokenConfig & { appSecret: string | null; graphApiVersion: string } {
  const config = getMetaWebhookConfig();
  return {
    accessToken: config.accessToken,
    accessTokenPageId: config.accessTokenPageId,
    unboundPageTokenEnabled: config.unboundPageTokenEnabled,
    appSecret: config.appSecret,
    graphApiVersion: config.graphApiVersion,
  };
}

export function classifyStoredHistoricalLead(row: {
  enrichmentMetadataJson?: unknown;
  normalizedPayloadJson?: unknown;
}): MetaHistoricalExistingKind {
  if (!isSettledCaptureOnlyFacebookEvent(row)) return "unresolved";
  if (isIncompleteSettledLead(row)) return "incomplete";
  if (isSettledZapierFacebookCapture(row)) return "zapier";
  return "meta";
}

function isIncompleteSettledLead(row: { normalizedPayloadJson?: unknown }): boolean {
  const normalized = asRecord(row.normalizedPayloadJson);
  const source = asRecord(normalized?.source);
  const submitted = source?.submitted_at;
  const formId = source?.form_id;
  const custom = asRecord(normalized?.custom_fields);
  const contact = asRecord(normalized?.contact);
  const hasAnswers = Boolean(custom && Object.keys(custom).length > 0);
  const hasContact = Boolean(
    contact && (asString(contact.email) || asString(contact.phone) || asString(contact.first_name) || asString(contact.last_name))
  );
  if (typeof submitted !== "string" || submitted.length === 0) return true;
  if (typeof formId !== "string" || formId.length === 0) return true;
  return !hasAnswers && !hasContact;
}

export async function findExistingHistoricalLeads(
  leadgenIds: string[]
): Promise<Map<string, MetaHistoricalExistingKind>> {
  const unique = [...new Set(leadgenIds.map((id) => id.trim()).filter((id) => id.length > 0))];
  const found = new Map<string, MetaHistoricalExistingKind>();
  for (let offset = 0; offset < unique.length; offset += 200) {
    const slice = unique.slice(offset, offset + 200);
    const rows = await prisma.sourceLeadEvent.findMany({
      where: historicalCanonicalLeadWhere(slice),
      orderBy: { receivedAt: "asc" },
      select: {
        sourceLeadId: true,
        enrichmentMetadataJson: true,
        normalizedPayloadJson: true,
      },
    });
    for (const row of rows) {
      const id = row.sourceLeadId?.trim();
      if (!id) continue;
      const kind = classifyStoredHistoricalLead(row);
      const current = found.get(id);
      if (!current || (current === "unresolved" && kind !== "unresolved")) found.set(id, kind);
    }
  }
  return found;
}

function readCreatedTime(value: unknown): { raw: string; iso: string } | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value > 10_000_000_000 ? value : value * 1000;
    const date = new Date(ms);
    if (Number.isNaN(date.getTime())) return null;
    return { raw: String(value), iso: date.toISOString() };
  }
  const text = asString(value);
  if (!text) return null;
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) return null;
  return { raw: text, iso: new Date(ms).toISOString() };
}

function inRequestedRange(iso: string, scope: MetaHistoricalRecoveryScope): boolean {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return false;
  if (scope.createdAfter && ms < Date.parse(scope.createdAfter)) return false;
  if (scope.createdBefore && ms >= Date.parse(scope.createdBefore)) return false;
  return true;
}

function noteCreatedTime(state: MetaHistoricalRecoveryCheckpoint, iso: string): void {
  if (!state.earliestCreatedTime || iso < state.earliestCreatedTime) state.earliestCreatedTime = iso;
  if (!state.latestCreatedTime || iso > state.latestCreatedTime) state.latestCreatedTime = iso;
}

function clipDiagnostic(value: string): string {
  const trimmed = value.trim();
  return trimmed.length > MAX_DIAGNOSTIC ? `${trimmed.slice(0, MAX_DIAGNOSTIC)}…` : trimmed;
}

function graphCodeOf(body: unknown): string | null {
  const record = asRecord(body);
  return readMetaGraphError(record)?.code ?? null;
}

function classifyCollection(status: number, body: unknown): MetaGraphOutcome {
  if (status >= 200 && status < 300) {
    return Array.isArray(asRecord(body)?.data) ? "success" : "malformed";
  }
  return classifyMetaGraphResult({
    ok: false,
    status,
    body: asRecord(body),
  });
}

async function graphGet(input: {
  path: string;
  token: string;
  appSecret: string | null;
  version: string;
  params: URLSearchParams;
  fetchImpl: FetchLike;
}): Promise<{ status: number; body: unknown }> {
  const params = new URLSearchParams(input.params);
  if (input.appSecret) {
    params.set("appsecret_proof", buildMetaAppSecretProof(input.token, input.appSecret));
  }
  const query = params.toString();
  const url = `https://graph.facebook.com/${input.version}/${input.path}${query ? `?${query}` : ""}`;
  try {
    const response = await input.fetchImpl(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${input.token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(META_GRAPH_FETCH_TIMEOUT_MS),
    });
    const body = (await response.json().catch(() => null)) as unknown;
    return { status: response.status, body };
  } catch {
    return { status: 0, body: null };
  }
}

async function graphGetWithRetry(input: {
  path: string;
  token: string;
  appSecret: string | null;
  version: string;
  params: URLSearchParams;
  fetchImpl: FetchLike;
  sleep: (ms: number) => Promise<void>;
  maxRetries: number;
  onCall: () => void;
}): Promise<{ status: number; body: unknown; outcome: MetaGraphOutcome; exhausted: boolean }> {
  let attempt = 0;
  for (;;) {
    input.onCall();
    const result = await graphGet(input);
    const outcome = classifyCollection(result.status, result.body);
    if (outcome !== "retryable_failure") return { ...result, outcome, exhausted: false };
    if (attempt >= input.maxRetries) return { ...result, outcome, exhausted: true };
    attempt += 1;
    await input.sleep(Math.min(1000, 200 * 2 ** (attempt - 1)));
  }
}

function nextCursor(body: unknown, previous: string | null): string | null {
  const paging = asRecord(asRecord(body)?.paging);
  if (!paging?.next) return null;
  const after = asString(asRecord(paging.cursors)?.after);
  if (!after || after === previous) return null;
  return after;
}

function timeFilters(scope: MetaHistoricalRecoveryScope): string | null {
  const filters: Array<{ field: "time_created"; operator: string; value: number }> = [];
  if (scope.createdAfter) {
    filters.push({
      field: "time_created",
      operator: "GREATER_THAN_OR_EQUAL",
      value: Math.floor(Date.parse(scope.createdAfter) / 1000),
    });
  }
  if (scope.createdBefore) {
    filters.push({
      field: "time_created",
      operator: "LESS_THAN",
      value: Math.floor(Date.parse(scope.createdBefore) / 1000),
    });
  }
  return filters.length > 0 ? JSON.stringify(filters) : null;
}

function filteringRejected(body: unknown): boolean {
  const detail = readMetaGraphError(asRecord(body));
  if (detail?.code !== "100") return false;
  const message = detail.message?.toLowerCase() ?? "";
  return message.includes("filter") || message.includes("time_created") || message.length === 0;
}

async function mapPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return;
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const current = next;
      next += 1;
      if (current >= items.length) return;
      const item = items[current];
      if (item === undefined) return;
      await fn(item);
    }
  });
  await Promise.all(workers);
}

function countExisting(
  counts: MetaHistoricalRecoveryCounts,
  kind: MetaHistoricalExistingKind,
  mode: MetaHistoricalRecoveryMode
): void {
  counts.accessibleLeads += 1;
  counts.existingCanonicalIds += 1;
  if (mode === "import") counts.importSkippedExisting += 1;
  if (kind === "zapier") counts.existingZapier += 1;
  else if (kind === "meta") counts.existingMeta += 1;
  else if (kind === "incomplete") counts.existingIncomplete += 1;
  else counts.unresolvedExisting += 1;
}

function freshCheckpoint(input: {
  scope: MetaHistoricalRecoveryScope;
  scopeKey: string;
  version: string;
  runId: string;
}): MetaHistoricalRecoveryCheckpoint {
  return {
    version: META_HISTORICAL_RECOVERY_CHECKPOINT_VERSION,
    scopeKey: input.scopeKey,
    graphApiVersion: input.version,
    runId: input.runId,
    pageIds: input.scope.pageIds,
    requestedFormIds: input.scope.formIds,
    pageIndex: 0,
    formCursor: null,
    formsEnumerated: false,
    pendingForms: [],
    currentForm: null,
    completedFormKeys: [],
    discoveredFormIds: [],
    counts: emptyHistoricalRecoveryCounts(),
    earliestCreatedTime: null,
    latestCreatedTime: null,
    inaccessibleForms: [],
    permissionFailures: [],
    dateFilterMode: "graph",
    complete: false,
    stopReason: null,
  };
}

function readCounts(value: unknown): MetaHistoricalRecoveryCounts | null {
  const record = asRecord(value);
  if (!record) return null;
  const counts = emptyHistoricalRecoveryCounts();
  for (const key of Object.keys(counts) as Array<keyof MetaHistoricalRecoveryCounts>) {
    const raw = record[key];
    if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) return null;
    counts[key] = raw;
  }
  return counts;
}

function readForms(value: unknown): MetaHistoricalDiscoveredForm[] | null {
  if (!Array.isArray(value) || value.length > MAX_COMPLETED_FORMS) return null;
  const forms: MetaHistoricalDiscoveredForm[] = [];
  for (const item of value) {
    const row = asRecord(item);
    const page = row ? readFacebookId(row.pageId) : null;
    const form = row ? readFacebookId(row.formId) : null;
    if (!page?.ok || !form?.ok) return null;
    forms.push({
      pageId: page.value,
      formId: form.value,
      name: asString(row?.name),
      status: asString(row?.status),
    });
  }
  return forms;
}

function readFailures(value: unknown): MetaHistoricalFailureDetail[] | null {
  if (!Array.isArray(value) || value.length > MAX_PAGES + MAX_COMPLETED_FORMS) return null;
  const failures: MetaHistoricalFailureDetail[] = [];
  for (const item of value) {
    const row = asRecord(item);
    if (!row) return null;
    const page = row.pageId == null ? null : readFacebookId(row.pageId);
    const form = row.formId == null ? null : readFacebookId(row.formId);
    if (row.pageId != null && !page?.ok) return null;
    if (row.formId != null && !form?.ok) return null;
    const diagnostic = asString(row.diagnostic);
    if (!diagnostic) return null;
    failures.push({
      pageId: page?.ok ? page.value : null,
      formId: form?.ok ? form.value : null,
      graphCode: asString(row.graphCode),
      diagnostic: clipDiagnostic(diagnostic),
    });
  }
  return failures;
}

function readCheckpoint(
  raw: unknown,
  scope: MetaHistoricalRecoveryScope,
  scopeKey: string
): MetaHistoricalRecoveryCheckpoint | MetaHistoricalRecoveryFailure | null {
  if (raw == null) return null;
  const record = asRecord(raw);
  if (!record || record.version !== META_HISTORICAL_RECOVERY_CHECKPOINT_VERSION) {
    return failure("checkpoint_invalid", "Checkpoint version is not supported.");
  }
  if (record.scopeKey !== scopeKey) {
    return failure("checkpoint_scope_mismatch", "Checkpoint scope does not match this Page, form, and date window.");
  }
  const counts = readCounts(record.counts);
  const pending = readForms(record.pendingForms);
  const failures = readFailures(record.permissionFailures);
  const inaccessible = readFailures(record.inaccessibleForms);
  if (!counts || !pending || !failures || !inaccessible) {
    return failure("checkpoint_invalid", "Checkpoint counts or form progress could not be read.");
  }
  if (!Array.isArray(record.pageIds) || record.pageIds.join(",") !== scope.pageIds.join(",")) {
    return failure("checkpoint_scope_mismatch", "Checkpoint Page order does not match this request.");
  }
  const completed = Array.isArray(record.completedFormKeys)
    ? record.completedFormKeys.filter((item): item is string => typeof item === "string").slice(0, MAX_COMPLETED_FORMS)
    : null;
  const discovered = Array.isArray(record.discoveredFormIds)
    ? record.discoveredFormIds.filter((item): item is string => typeof item === "string").slice(0, MAX_COMPLETED_FORMS)
    : null;
  const pageIndex = record.pageIndex;
  if (!completed || !discovered || typeof pageIndex !== "number" || pageIndex < 0 || pageIndex > scope.pageIds.length) {
    return failure("checkpoint_invalid", "Checkpoint progress could not be read.");
  }
  let currentForm: MetaHistoricalRecoveryCheckpoint["currentForm"] = null;
  if (record.currentForm != null) {
    const forms = readForms([record.currentForm]);
    const cursor = asString(asRecord(record.currentForm)?.leadCursor);
    const form = forms?.[0];
    if (!form) return failure("checkpoint_invalid", "Checkpoint lead cursor could not be read.");
    currentForm = { ...form, leadCursor: cursor };
  }
  return {
    version: META_HISTORICAL_RECOVERY_CHECKPOINT_VERSION,
    scopeKey,
    graphApiVersion: asString(record.graphApiVersion) ?? "v25.0",
    runId: asString(record.runId) ?? randomUUID(),
    pageIds: scope.pageIds,
    requestedFormIds: scope.formIds,
    pageIndex,
    formCursor: asString(record.formCursor),
    formsEnumerated: record.formsEnumerated === true,
    pendingForms: pending,
    currentForm,
    completedFormKeys: completed,
    discoveredFormIds: discovered,
    counts,
    earliestCreatedTime: asString(record.earliestCreatedTime),
    latestCreatedTime: asString(record.latestCreatedTime),
    inaccessibleForms: inaccessible,
    permissionFailures: failures,
    dateFilterMode: record.dateFilterMode === "client" ? "client" : "graph",
    complete: record.complete === true,
    stopReason: null,
  };
}

function scrubReport<T>(value: T): T {
  const hidden = new Set([
    "email",
    "phone",
    "phone_number",
    "field_data",
    "fieldData",
    "first_name",
    "last_name",
    "full_name",
    "access_token",
    "accessToken",
    "tokenCiphertext",
    "custom_disclaimer_responses",
    "graphLead",
  ]);
  const walk = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(walk);
    const record = asRecord(input);
    if (!record) return input;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(record)) {
      if (hidden.has(key)) continue;
      out[key] = walk(child);
    }
    return out;
  };
  return walk(value) as T;
}

function toReport(input: {
  state: MetaHistoricalRecoveryCheckpoint;
  scope: MetaHistoricalRecoveryScope;
  mode: MetaHistoricalRecoveryMode;
  graphCalls: number;
}): MetaHistoricalRecoveryReport {
  const { state, scope, mode } = input;
  const discovered = new Set(state.discoveredFormIds);
  const formsNotFound = state.complete ? (scope.formIds ?? []).filter((id) => !discovered.has(id)) : [];
  const counts = state.counts;
  const report: MetaHistoricalRecoveryReport = {
    ok: true,
    contract: "sa360.meta_historical_lead_recovery.v1",
    mode,
    runId: state.runId,
    graphApiVersion: state.graphApiVersion,
    scope,
    pagesRequested: state.pageIds.length,
    pagesScanned: state.complete ? state.pageIds.length : state.pageIndex,
    pageInProgress: state.complete ? null : state.pageIds[state.pageIndex] ?? null,
    formsDiscovered: state.discoveredFormIds.length,
    formsScanned: state.completedFormKeys.length,
    formsNotFound,
    observedCreatedTimeRange: {
      earliest: state.earliestCreatedTime,
      latest: state.latestCreatedTime,
    },
    requestedDateRange: { createdAfter: scope.createdAfter, createdBefore: scope.createdBefore },
    counts,
    permissionFailures: state.permissionFailures,
    inaccessibleForms: state.inaccessibleForms,
    scan: {
      complete: state.complete,
      reason: state.complete ? null : state.stopReason,
      dateFilterMode: state.dateFilterMode,
    },
    importEligibility: {
      eligible: counts.importEligible,
      blockedByExisting: counts.existingCanonicalIds,
      blockedByMissingTimestamp: counts.missingCreatedTime,
      blockedByDateRange: counts.outsideDateRange,
      blockedByFormIdentity: counts.formIdentityMismatches,
      importExecuted: mode === "import",
    },
    writes: {
      sourceLeadEventsCreated: mode === "import" ? counts.imported : 0,
      clientsCreated: 0,
      sourceAssociationsCreated: 0,
      deliveryJobsEnqueued: 0,
    },
    checkpoint: state,
    progress: {
      stage: state.complete ? "complete" : state.formsEnumerated || state.currentForm ? "leads" : "forms",
      pagesFinished: state.complete ? state.pageIds.length : state.pageIndex,
      formsDiscovered: state.discoveredFormIds.length,
      formsCompleted: state.completedFormKeys.length,
      graphCallsThisRequest: input.graphCalls,
    },
  };
  return scrubReport(report);
}

async function resolveExactPageToken(input: {
  pageId: string;
  config: MetaPageTokenConfig & { appSecret: string | null; graphApiVersion: string };
  deps: MetaHistoricalRecoveryDeps;
  fetchImpl: FetchLike;
  secrets: Array<string | null>;
}): Promise<PageToken> {
  const resolve = input.deps.resolvePageTokenImpl ?? resolveMetaCapturePageToken;
  const resolved = await resolve(input.pageId, input.config, input.deps);
  if (!resolved.ok) {
    return {
      ok: false,
      retryable: resolved.reason === "page_token_exchange_unavailable",
      diagnostic: clipDiagnostic(redactMetaSecretText(resolved.diagnostic, input.secrets)),
      graphCode: null,
    };
  }
  input.secrets.push(resolved.accessToken);
  if (resolved.credentialKind !== "system_user") {
    return { ok: true, accessToken: resolved.accessToken };
  }
  const exchange = input.deps.exchangeSystemUserPageTokenImpl ?? exchangeSystemUserPageToken;
  let exchanged: SystemUserPageTokenExchange;
  try {
    exchanged = await exchange({
      systemUserToken: resolved.accessToken,
      pageId: input.pageId,
      appSecret: input.config.appSecret,
      graphApiVersion: input.config.graphApiVersion,
      fetchImpl: input.fetchImpl,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "page_token_exchange_threw";
    return {
      ok: false,
      retryable: true,
      diagnostic: clipDiagnostic(redactMetaSecretText(message, input.secrets)),
      graphCode: null,
    };
  }
  if (exchanged.ok) input.secrets.push(exchanged.accessToken);
  const requested = readFacebookId(input.pageId);
  if (!exchanged.ok || !requested.ok || exchanged.pageId !== requested.value) {
    return {
      ok: false,
      retryable: exchanged.ok ? false : exchanged.retryable,
      diagnostic: clipDiagnostic(
        redactMetaSecretText(
          exchanged.ok
            ? `No Page access token matched Page ${input.pageId}. A token for a different Page was not used.`
            : exchanged.diagnostic,
          input.secrets
        )
      ),
      graphCode: exchanged.ok ? null : exchanged.graphCode,
    };
  }
  return { ok: true, accessToken: exchanged.accessToken };
}

function queueForm(
  state: MetaHistoricalRecoveryCheckpoint,
  scope: MetaHistoricalRecoveryScope,
  form: MetaHistoricalDiscoveredForm
): void {
  const key = historicalFormKey(form.pageId, form.formId);
  if (state.completedFormKeys.includes(key)) return;
  if (state.pendingForms.some((item) => historicalFormKey(item.pageId, item.formId) === key)) return;
  if (state.currentForm && historicalFormKey(state.currentForm.pageId, state.currentForm.formId) === key) return;
  if (scope.formIds && !scope.formIds.includes(form.formId)) return;
  state.pendingForms.push(form);
  state.discoveredFormIds.push(form.formId);
}

async function accountLead(input: {
  state: MetaHistoricalRecoveryCheckpoint;
  scope: MetaHistoricalRecoveryScope;
  mode: MetaHistoricalRecoveryMode;
  pageId: string;
  formId: string;
  formName: string | null;
  graphLead: Record<string, unknown>;
  existing: Map<string, MetaHistoricalExistingKind>;
  now: Date;
  captureLead?: MetaHistoricalRecoveryDeps["captureLeadImpl"];
}): Promise<void> {
  const { state } = input;
  const leadgen = readFacebookId(input.graphLead.id);
  const created = readCreatedTime(input.graphLead.created_time);
  if (created) noteCreatedTime(state, created.iso);
  if (!leadgen.ok) {
    state.counts.missingMetadata += 1;
    return;
  }
  if (!created) {
    state.counts.accessibleLeads += 1;
    state.counts.missingCreatedTime += 1;
    state.counts.missingMetadata += 1;
    return;
  }
  if (!inRequestedRange(created.iso, input.scope)) {
    state.counts.outsideDateRange += 1;
    return;
  }
  const graphForm = readFacebookId(input.graphLead.form_id);
  if (graphForm.ok && graphForm.value !== input.formId) {
    state.counts.accessibleLeads += 1;
    state.counts.formIdentityMismatches += 1;
    return;
  }
  const disclaimers = input.graphLead.custom_disclaimer_responses;
  if (Array.isArray(disclaimers) && disclaimers.length > 0) state.counts.consentEvidencePresent += 1;
  else state.counts.consentEvidenceAbsent += 1;
  const organic = input.graphLead.is_organic === true;
  const adId = asString(input.graphLead.ad_id);
  if (!Array.isArray(input.graphLead.field_data) || (!organic && !adId)) {
    state.counts.missingMetadata += 1;
  }

  if (input.mode === "preview") {
    const kind = input.existing.get(leadgen.value);
    if (kind) {
      countExisting(state.counts, kind, "preview");
      return;
    }
    state.counts.accessibleLeads += 1;
    state.counts.potentiallyRecoverable += 1;
    state.counts.importEligible += 1;
    return;
  }

  if (!input.captureLead) {
    throw new Error("historical_import_capture_required");
  }
  const outcome = await input.captureLead({
    pageId: input.pageId,
    formId: input.formId,
    formName: input.formName,
    leadgenId: leadgen.value,
    graphLead: input.graphLead,
    createdTimeRaw: created.raw,
    createdTimeIso: created.iso,
    runId: state.runId,
    now: input.now,
  });
  if (outcome.action === "imported") {
    state.counts.accessibleLeads += 1;
    state.counts.potentiallyRecoverable += 1;
    state.counts.importEligible += 1;
    state.counts.imported += 1;
    return;
  }
  countExisting(state.counts, outcome.kind, "import");
}

export async function runHistoricalMetaLeadScan(
  input: RunHistoricalMetaLeadRecoveryInput,
  deps: MetaHistoricalRecoveryDeps = {}
): Promise<MetaHistoricalRecoveryReport | MetaHistoricalRecoveryFailure> {
  const recoveryEnabled = input.recoveryEnabled ?? isMetaHistoricalLeadRecoveryEnabled();
  if (!recoveryEnabled) {
    return failure(
      "recovery_disabled",
      "SA360_META_HISTORICAL_LEAD_RECOVERY_ENABLED is not true. Graph was not called."
    );
  }
  if (input.mode === "import") {
    const importEnabled = input.importEnabled ?? isMetaHistoricalLeadImportEnabled();
    if (!importEnabled) {
      return failure(
        "import_disabled",
        "SA360_META_HISTORICAL_LEAD_IMPORT_ENABLED is not true. No historical lead was written."
      );
    }
    if (input.confirmation !== META_HISTORICAL_LEAD_IMPORT_CONFIRMATION) {
      return failure(
        "confirmation_required",
        "Import requires confirmation import-historical-meta-leads. No historical lead was written."
      );
    }
    if (!deps.captureLeadImpl) {
      throw new Error("historical_import_capture_required");
    }
  }

  const scopeOrError = historicalRecoveryScopeError(input);
  if ("ok" in scopeOrError) return scopeOrError;
  const scope = scopeOrError;
  const scopeKey = historicalRecoveryScopeKey(scope);
  const config = (deps.getPageTokenConfigImpl ?? defaultPageTokenConfig)();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = input.now ?? (deps.now ?? (() => new Date()))();
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const maxGraphCalls = clampInt(input.maxGraphCalls, DEFAULT_GRAPH_CALLS, 1, MAX_GRAPH_CALLS);
  const maxRetries = clampInt(input.maxRetries, 3, 0, 6);
  const concurrency = clampInt(input.concurrency, DEFAULT_CONCURRENCY, 1, MAX_CONCURRENCY);
  const pageSize = clampInt(input.graphPageSize, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const parsedCheckpoint = readCheckpoint(input.checkpoint, scope, scopeKey);
  if (parsedCheckpoint && "ok" in parsedCheckpoint) return parsedCheckpoint;
  const state =
    parsedCheckpoint ??
    freshCheckpoint({
      scope,
      scopeKey,
      version: config.graphApiVersion,
      runId: input.runId ?? randomUUID(),
    });
  state.graphApiVersion = config.graphApiVersion;
  state.stopReason = null;
  if (state.complete) return toReport({ state, scope, mode: input.mode, graphCalls: 0 });

  const secrets: Array<string | null> = [config.appSecret];
  const tokenCache = new Map<string, PageToken>();
  let graphCalls = 0;

  const tokenFor = async (pageId: string): Promise<PageToken> => {
    const cached = tokenCache.get(pageId);
    if (cached) return cached;
    const resolved = await resolveExactPageToken({ pageId, config, deps, fetchImpl, secrets });
    tokenCache.set(pageId, resolved);
    return resolved;
  };

  const callGraph = async (path: string, token: string, params: URLSearchParams) => {
    const result = await graphGetWithRetry({
      path,
      token,
      appSecret: config.appSecret,
      version: config.graphApiVersion,
      params,
      fetchImpl,
      sleep,
      maxRetries,
      onCall: () => {
        graphCalls += 1;
      },
    });
    if (result.outcome === "retryable_failure" && result.exhausted) {
      state.stopReason = "rate_limited";
    }
    return result;
  };

  while (!state.complete && graphCalls < maxGraphCalls && !state.stopReason) {
    const pageId = state.pageIds[state.pageIndex];
    if (!pageId) {
      state.complete = true;
      state.stopReason = null;
      break;
    }
    const token = await tokenFor(pageId);
    if (!token.ok) {
      if (token.retryable) {
        state.stopReason = "page_token_retryable";
        break;
      }
      state.permissionFailures.push({
        pageId,
        formId: null,
        graphCode: token.graphCode,
        diagnostic: token.diagnostic,
      });
      state.counts.permissionFailures += 1;
      state.pageIndex += 1;
      state.formCursor = null;
      state.formsEnumerated = false;
      state.pendingForms = [];
      state.currentForm = null;
      continue;
    }

    if (!state.formsEnumerated) {
      const params = new URLSearchParams({ fields: META_LEADGEN_FORM_FIELDS, limit: String(pageSize) });
      if (state.formCursor) params.set("after", state.formCursor);
      const page = await callGraph(`${pageId}/leadgen_forms`, token.accessToken, params);
      if (state.stopReason) break;
      if (page.outcome !== "success") {
        state.permissionFailures.push({
          pageId,
          formId: null,
          graphCode: graphCodeOf(page.body),
          diagnostic: clipDiagnostic(
            redactMetaSecretText(
              `Meta refused leadgen_forms for Page ${pageId} (${page.outcome}, status ${page.status}).`,
              secrets
            )
          ),
        });
        state.counts.permissionFailures += 1;
        state.pageIndex += 1;
        state.formCursor = null;
        state.formsEnumerated = false;
        continue;
      }
      const rows = Array.isArray(asRecord(page.body)?.data) ? (asRecord(page.body)?.data as unknown[]) : [];
      for (const row of rows) {
        const record = asRecord(row);
        const form = readFacebookId(record?.id);
        if (!form.ok) continue;
        queueForm(state, scope, {
          pageId,
          formId: form.value,
          name: asString(record?.name),
          status: asString(record?.status),
        });
      }
      const cursor = nextCursor(page.body, state.formCursor);
      if (cursor) state.formCursor = cursor;
      else {
        state.formCursor = null;
        state.formsEnumerated = true;
      }
      continue;
    }

    if (!state.currentForm) {
      const next = state.pendingForms.shift() ?? null;
      if (!next) {
        state.pageIndex += 1;
        state.formsEnumerated = false;
        state.formCursor = null;
        continue;
      }
      state.currentForm = { ...next, leadCursor: null };
      continue;
    }

    const form = state.currentForm;
    const params = new URLSearchParams({ fields: META_FORM_LEAD_FIELD_LIST, limit: String(pageSize) });
    if (form.leadCursor) params.set("after", form.leadCursor);
    const filters = state.dateFilterMode === "graph" ? timeFilters(scope) : null;
    if (filters) params.set("filtering", filters);
    let page = await callGraph(`${form.formId}/leads`, token.accessToken, params);
    if (
      filters &&
      page.outcome !== "success" &&
      !page.exhausted &&
      filteringRejected(page.body) &&
      graphCalls < maxGraphCalls
    ) {
      state.dateFilterMode = "client";
      params.delete("filtering");
      page = await callGraph(`${form.formId}/leads`, token.accessToken, params);
    }
    if (state.stopReason) break;
    if (page.outcome !== "success") {
      state.inaccessibleForms.push({
        pageId,
        formId: form.formId,
        graphCode: graphCodeOf(page.body),
        diagnostic: clipDiagnostic(
          redactMetaSecretText(
            `Meta refused leads for form ${form.formId} (${page.outcome}, status ${page.status}).`,
            secrets
          )
        ),
      });
      state.counts.inaccessibleForms += 1;
      state.completedFormKeys.push(historicalFormKey(pageId, form.formId));
      state.currentForm = null;
      continue;
    }
    const leads = (Array.isArray(asRecord(page.body)?.data) ? (asRecord(page.body)?.data as unknown[]) : [])
      .map((item) => asRecord(item))
      .filter((item): item is Record<string, unknown> => item !== null);
    const existing =
      input.mode === "preview"
        ? await (deps.findExistingByLeadgenIdsImpl ?? findExistingHistoricalLeads)(
            leads.flatMap((lead) => {
              const id = readFacebookId(lead.id);
              return id.ok ? [id.value] : [];
            })
          )
        : new Map<string, MetaHistoricalExistingKind>();
    await mapPool(leads, concurrency, async (lead) => {
      await accountLead({
        state,
        scope,
        mode: input.mode,
        pageId,
        formId: form.formId,
        formName: form.name,
        graphLead: lead,
        existing,
        now,
        captureLead: input.mode === "import" ? deps.captureLeadImpl : undefined,
      });
    });
    const cursor = nextCursor(page.body, form.leadCursor);
    if (cursor) state.currentForm = { ...form, leadCursor: cursor };
    else {
      state.completedFormKeys.push(historicalFormKey(pageId, form.formId));
      state.currentForm = null;
    }
  }

  if (!state.complete && !state.stopReason && graphCalls >= maxGraphCalls) {
    state.stopReason = "graph_call_budget";
  }
  return toReport({ state, scope, mode: input.mode, graphCalls });
}

export async function previewHistoricalMetaLeads(
  input: Omit<RunHistoricalMetaLeadRecoveryInput, "mode" | "confirmation" | "importEnabled">,
  deps: MetaHistoricalRecoveryDeps = {}
): Promise<MetaHistoricalRecoveryReport | MetaHistoricalRecoveryFailure> {
  return runHistoricalMetaLeadScan({ ...input, mode: "preview" }, deps);
}

export function historicalReportContainsSecret(value: unknown, secret: string): boolean {
  return JSON.stringify(value).includes(secret);
}
