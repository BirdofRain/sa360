import {
  NATIVE_FUNNEL_CONTRACT_VERSION,
  nativeFunnelTemplate,
  normalizeNativeFunnelSlug,
  validateNativeFunnelContent,
  type NativeFunnelContent,
  type NativeFunnelLifecycle,
  type NativeFunnelRevisionSummary,
  type NativeFunnelView,
} from "@sa360/shared";

/**
 * Parsing for native funnel API responses.
 *
 * A response that does not match the contract is refused rather than rendered,
 * so a partial or stale payload cannot be presented to an operator as the
 * current draft.
 */

export type NativeFunnelFailure = {
  ok: false;
  message: string;
  code?: string;
  revision?: number;
  issues?: { path: string; message: string }[];
};

const LIFECYCLES: NativeFunnelLifecycle[] = ["draft", "published", "archived"];
const REVISION_KINDS = ["draft_save", "publish", "restore"];

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function parseRevision(value: unknown): NativeFunnelRevisionSummary | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (typeof record.revisionNumber !== "number" || !Number.isInteger(record.revisionNumber)) return null;
  if (!isString(record.kind) || !REVISION_KINDS.includes(record.kind)) return null;
  if (!isString(record.actor) || !isString(record.createdAt)) return null;
  if (record.note !== null && !isString(record.note)) return null;
  if (record.restoredFrom !== null && typeof record.restoredFrom !== "number") return null;
  return {
    revisionNumber: record.revisionNumber,
    kind: record.kind as NativeFunnelRevisionSummary["kind"],
    note: record.note as string | null,
    actor: record.actor,
    createdAt: record.createdAt,
    restoredFrom: record.restoredFrom as number | null,
  };
}

function parseContent(value: unknown): NativeFunnelContent | null {
  const validated = validateNativeFunnelContent(value);
  return validated.ok ? validated.content : null;
}

export function parseNativeFunnelView(value: unknown): NativeFunnelView | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const envelope = value as Record<string, unknown>;
  const raw = envelope.funnel;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  if (record.contractVersion !== NATIVE_FUNNEL_CONTRACT_VERSION) return null;
  if (!isString(record.sourceFunnelId) || !isString(record.nativeFunnelId)) return null;
  if (!isString(record.name) || !isString(record.slug)) return null;
  if (!normalizeNativeFunnelSlug(record.slug).ok) return null;
  const template = isString(record.templateKey) ? nativeFunnelTemplate(record.templateKey) : null;
  if (!template) return null;
  if (!isString(record.lifecycle) || !LIFECYCLES.includes(record.lifecycle as NativeFunnelLifecycle)) {
    return null;
  }
  if (typeof record.revision !== "number" || !Number.isInteger(record.revision)) return null;
  if (record.leadDeliveryEnabled !== false) return null;

  const draft = parseContent(record.draft);
  if (!draft) return null;
  const published = record.published === null ? null : parseContent(record.published);
  if (record.published !== null && !published) return null;

  if (!Array.isArray(record.revisions)) return null;
  const revisions: NativeFunnelRevisionSummary[] = [];
  for (const item of record.revisions) {
    const revision = parseRevision(item);
    if (!revision) return null;
    revisions.push(revision);
  }

  const scheduling = record.scheduling as NativeFunnelView["scheduling"] | undefined;
  if (!scheduling || scheduling.sourceFunnelId !== record.sourceFunnelId) return null;
  const attribution = record.attribution as NativeFunnelView["attribution"] | undefined;
  if (!attribution || attribution.sourceFunnelId !== record.sourceFunnelId) return null;

  return {
    contractVersion: NATIVE_FUNNEL_CONTRACT_VERSION,
    sourceFunnelId: record.sourceFunnelId,
    nativeFunnelId: record.nativeFunnelId,
    name: record.name,
    slug: record.slug,
    publicRoute: isString(record.publicRoute) ? record.publicRoute : `/f/${record.slug}`,
    templateKey: template,
    lifecycle: record.lifecycle as NativeFunnelLifecycle,
    revision: record.revision,
    draft,
    draftUpdatedAt: isString(record.draftUpdatedAt) ? record.draftUpdatedAt : null,
    publishedRevisionNumber:
      typeof record.publishedRevisionNumber === "number" ? record.publishedRevisionNumber : null,
    published,
    publishedAt: isString(record.publishedAt) ? record.publishedAt : null,
    revisions,
    leadDeliveryEnabled: false,
    publiclyAccessible: record.publiclyAccessible === true,
    duplicatedFromSourceFunnelId: isString(record.duplicatedFromSourceFunnelId)
      ? record.duplicatedFromSourceFunnelId
      : null,
    archivedAt: isString(record.archivedAt) ? record.archivedAt : null,
    scheduling,
    attribution,
  };
}

export function parseNativeFunnelList(value: unknown): NativeFunnelView[] | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.funnels)) return null;
  const funnels: NativeFunnelView[] = [];
  for (const item of record.funnels) {
    const funnel = parseNativeFunnelView({ funnel: item });
    if (!funnel) return null;
    funnels.push(funnel);
  }
  return funnels;
}

/** Turn an admin API failure into an operator message without echoing a payload. */
export function nativeFunnelError(status: number, body: unknown): NativeFunnelFailure {
  if (status === 404) {
    return {
      ok: false,
      message:
        "Native funnel drafts are not available. SA360_NATIVE_FUNNEL_DRAFTS_ENABLED must be exactly true on the API.",
      code: "disabled_or_missing",
    };
  }
  const record = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const message = isString(record.error) ? record.error : "Unable to complete that funnel change.";
  return {
    ok: false,
    message,
    code: isString(record.code) ? record.code : undefined,
    revision: typeof record.revision === "number" ? record.revision : undefined,
    issues: Array.isArray(record.issues)
      ? record.issues
          .filter((issue): issue is { path: string; message: string } => {
            if (!issue || typeof issue !== "object") return false;
            const candidate = issue as Record<string, unknown>;
            return isString(candidate.path) && isString(candidate.message);
          })
          .slice(0, 20)
      : undefined,
  };
}
