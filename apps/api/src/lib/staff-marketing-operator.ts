import { Prisma, type PrismaClient } from "@prisma/client";

import { MARKETING_OPERATOR_PERMISSION } from "@sa360/shared/marketing-operator-access";

import { prisma as defaultPrisma } from "./db.js";

/**
 * Explicit marketing_operator grant for one staff principal.
 * A team role, an admin_coc grant, and a shared-password session do not create it.
 * Grant and revoke require a live admin_coc actor. They do not grant admin_coc.
 */

const EMAIL_PATTERN = /^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,255}\.[a-z]{2,}$/;
const SUB_PATTERN = /^[A-Za-z0-9_-]{10,255}$/;
const PRINCIPAL_PATTERN = /^c[a-z0-9]{24}$/;

export type StaffMarketingOperatorCode =
  | "rejected"
  | "missing_principal"
  | "email_mismatch"
  | "disabled"
  | "unbound"
  | "missing_grant"
  | "forbidden"
  | "unavailable";

type GrantDb = PrismaClient | Prisma.TransactionClient;

type LockedPrincipal = {
  id: string;
  email: string;
  status: string;
  provider: string;
  providerSubject: string | null;
  disabledAt: Date | null;
};

export type StaffMarketingOperatorGrantRecord = {
  staffPermissionId: string;
  staffPrincipalId: string;
  email: string;
  permission: typeof MARKETING_OPERATOR_PERMISSION;
  status: "granted" | "revoked";
  grantedAt: Date;
  revokedAt: Date | null;
};

export async function grantMarketingOperator(
  input: { actorStaffPrincipalId: string; staffPrincipalId: string; email: string; now?: Date },
  db: PrismaClient = defaultPrisma
): Promise<
  { ok: true; grant: StaffMarketingOperatorGrantRecord; alreadyGranted: boolean } | { ok: false; code: StaffMarketingOperatorCode }
> {
  const email = normalizeEmail(input.email);
  if (!PRINCIPAL_PATTERN.test(input.actorStaffPrincipalId) || !PRINCIPAL_PATTERN.test(input.staffPrincipalId) || !email) {
    return { ok: false, code: "rejected" };
  }
  const now = input.now ?? new Date();
  try {
    return await db.$transaction(async (tx) => {
      const actor = await lockSorted(tx, input.actorStaffPrincipalId, input.staffPrincipalId);
      if (!actor.ok) return actor;
      if (!(await actorIsAdministrator(tx, actor.actor))) return { ok: false as const, code: "forbidden" as const };
      const usable = usableForGrant(actor.target, email);
      if (!usable.ok) return usable;
      const existing = await grantedRow(tx, actor.target.id);
      if (existing) {
        return {
          ok: true as const,
          alreadyGranted: true,
          grant: toRecord(existing, actor.target.id, actor.target.email, "granted"),
        };
      }
      const created = await tx.staffPermission.create({
        data: {
          staffPrincipalId: actor.target.id,
          permission: MARKETING_OPERATOR_PERMISSION,
          status: "granted",
          grantedAt: now,
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        select: { id: true, grantedAt: true, revokedAt: true },
      });
      await tx.staffManagementEvent.create({
        data: {
          staffPrincipalId: actor.target.id,
          actorStaffPrincipalId: actor.actor.id,
          kind: "role_changed",
          detail: "marketing_operator_granted",
          createdAt: now,
        },
      });
      return {
        ok: true as const,
        alreadyGranted: false,
        grant: toRecord(
          { id: created.id, grantedAt: created.grantedAt, revokedAt: null },
          actor.target.id,
          actor.target.email,
          "granted"
        ),
      };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const existing = await grantedRow(db, input.staffPrincipalId);
      const principal = await db.staffPrincipal.findUnique({
        where: { id: input.staffPrincipalId },
        select: { email: true },
      });
      if (existing && principal && principal.email === email) {
        return {
          ok: true,
          alreadyGranted: true,
          grant: toRecord(existing, input.staffPrincipalId, principal.email, "granted"),
        };
      }
    }
    return { ok: false, code: "unavailable" };
  }
}

export async function revokeMarketingOperator(
  input: { actorStaffPrincipalId: string; staffPrincipalId: string; email: string; now?: Date },
  db: PrismaClient = defaultPrisma
): Promise<{ ok: true; grant: StaffMarketingOperatorGrantRecord } | { ok: false; code: StaffMarketingOperatorCode }> {
  const email = normalizeEmail(input.email);
  if (!PRINCIPAL_PATTERN.test(input.actorStaffPrincipalId) || !PRINCIPAL_PATTERN.test(input.staffPrincipalId) || !email) {
    return { ok: false, code: "rejected" };
  }
  const now = input.now ?? new Date();
  try {
    return await db.$transaction(async (tx) => {
      const actor = await lockSorted(tx, input.actorStaffPrincipalId, input.staffPrincipalId);
      if (!actor.ok) return actor;
      if (!(await actorIsAdministrator(tx, actor.actor))) return { ok: false as const, code: "forbidden" as const };
      if (actor.target.email !== email) return { ok: false as const, code: "email_mismatch" as const };
      const revoked = await revokeGrantedRow(tx, actor.target.id, now);
      if (!revoked) return { ok: false as const, code: "missing_grant" as const };
      await tx.staffManagementEvent.create({
        data: {
          staffPrincipalId: actor.target.id,
          actorStaffPrincipalId: actor.actor.id,
          kind: "role_changed",
          detail: "marketing_operator_revoked",
          createdAt: now,
        },
      });
      return { ok: true as const, grant: toRecord(revoked, actor.target.id, actor.target.email, "revoked") };
    });
  } catch {
    return { ok: false, code: "unavailable" };
  }
}

/** Membership revoke clears this grant too. A missing row is not an error. */
export async function clearMarketingOperatorGrant(
  tx: Prisma.TransactionClient,
  staffPrincipalId: string,
  now: Date
): Promise<void> {
  await revokeGrantedRow(tx, staffPrincipalId, now);
}

/**
 * Live authorization predicate. The caller has already verified the assertion
 * or session. A disabled principal or a revoked row does not pass.
 */
export async function staffMarketingOperatorAllows(
  input: { staffPrincipalId: string },
  db: PrismaClient = defaultPrisma
): Promise<"allowed" | "absent" | "unavailable"> {
  if (!PRINCIPAL_PATTERN.test(input.staffPrincipalId)) return "absent";
  try {
    const rows = await db.$queryRaw<Array<{ id: string }>>`
      SELECT p.id
      FROM "StaffPermission" p
      JOIN "StaffPrincipal" s ON s.id = p."staffPrincipalId"
      WHERE p."staffPrincipalId" = ${input.staffPrincipalId}
        AND p.permission = 'marketing_operator'::"StaffPermissionKey"
        AND p.status = 'granted'::"StaffPermissionStatus"
        AND p."revokedAt" IS NULL
        AND s.status = 'active'::"StaffPrincipalStatus"
        AND s."disabledAt" IS NULL
        AND s.provider = 'google'::"StaffIdentityProvider"
        AND s."providerSubject" IS NOT NULL
      LIMIT 1
    `;
    return rows.length === 1 ? "allowed" : "absent";
  } catch {
    return "unavailable";
  }
}

async function revokeGrantedRow(
  tx: GrantDb,
  staffPrincipalId: string,
  now: Date
): Promise<{ id: string; grantedAt: Date; revokedAt: Date } | null> {
  const revoked = await tx.$queryRaw<Array<{ id: string; grantedAt: Date; revokedAt: Date }>>`
    UPDATE "StaffPermission"
    SET status = 'revoked'::"StaffPermissionStatus",
        "revokedAt" = ${now},
        "updatedAt" = ${now}
    WHERE "staffPrincipalId" = ${staffPrincipalId}
      AND permission = 'marketing_operator'::"StaffPermissionKey"
      AND status = 'granted'::"StaffPermissionStatus"
      AND "revokedAt" IS NULL
    RETURNING id, "grantedAt", "revokedAt"
  `;
  const row = revoked[0];
  if (!row?.revokedAt) return null;
  return row;
}

async function actorIsAdministrator(tx: GrantDb, actor: LockedPrincipal): Promise<boolean> {
  if (actor.status !== "active" || actor.disabledAt != null || actor.provider !== "google") return false;
  if (!actor.providerSubject || !SUB_PATTERN.test(actor.providerSubject)) return false;
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM "StaffPermission"
    WHERE "staffPrincipalId" = ${actor.id}
      AND permission = 'admin_coc'::"StaffPermissionKey"
      AND status = 'granted'::"StaffPermissionStatus"
      AND "revokedAt" IS NULL
    LIMIT 1
  `;
  return rows.length === 1;
}

async function lockSorted(
  tx: Prisma.TransactionClient,
  actorId: string,
  targetId: string
): Promise<{ ok: true; actor: LockedPrincipal; target: LockedPrincipal } | { ok: false; code: StaffMarketingOperatorCode }> {
  const ids = actorId === targetId ? [actorId] : [actorId, targetId].sort((left, right) => left.localeCompare(right));
  const locked = new Map<string, LockedPrincipal>();
  for (const id of ids) {
    const row = await lockPrincipal(tx, id);
    if (row) locked.set(row.id, row);
  }
  const actor = locked.get(actorId) ?? null;
  const target = locked.get(targetId) ?? null;
  if (!actor || actor.provider !== "google") return { ok: false, code: "forbidden" };
  if (!target || target.provider !== "google") return { ok: false, code: "missing_principal" };
  return { ok: true, actor, target };
}

async function lockPrincipal(tx: Prisma.TransactionClient, id: string): Promise<LockedPrincipal | null> {
  const rows = await tx.$queryRaw<LockedPrincipal[]>`
    SELECT id, email, status::text AS status, provider::text AS provider, "providerSubject", "disabledAt"
    FROM "StaffPrincipal"
    WHERE id = ${id}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

function usableForGrant(
  principal: LockedPrincipal,
  email: string
): { ok: true } | { ok: false; code: StaffMarketingOperatorCode } {
  if (principal.email !== email) return { ok: false, code: "email_mismatch" };
  if (principal.status !== "active" || principal.disabledAt != null) return { ok: false, code: "disabled" };
  if (!principal.providerSubject || !SUB_PATTERN.test(principal.providerSubject)) return { ok: false, code: "unbound" };
  return { ok: true };
}

async function grantedRow(
  db: GrantDb,
  staffPrincipalId: string
): Promise<{ id: string; grantedAt: Date; revokedAt: Date | null } | null> {
  return db.staffPermission.findFirst({
    where: {
      staffPrincipalId,
      permission: MARKETING_OPERATOR_PERMISSION,
      status: "granted",
      revokedAt: null,
    },
    select: { id: true, grantedAt: true, revokedAt: true },
  });
}

function toRecord(
  row: { id: string; grantedAt: Date; revokedAt: Date | null },
  staffPrincipalId: string,
  email: string,
  status: "granted" | "revoked"
): StaffMarketingOperatorGrantRecord {
  return {
    staffPermissionId: row.id,
    staffPrincipalId,
    email,
    permission: MARKETING_OPERATOR_PERMISSION,
    status,
    grantedAt: row.grantedAt,
    revokedAt: row.revokedAt,
  };
}

function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email) || email.length > 320 || email.includes(" ")) return null;
  return email;
}

function isUniqueViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return true;
  const text = err instanceof Error ? err.message : String(err);
  return text.includes("23505") || text.includes("StaffPermission_one_effective_grant_key");
}
