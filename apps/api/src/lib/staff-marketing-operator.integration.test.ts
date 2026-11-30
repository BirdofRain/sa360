/**
 * Local sa360_test proof for the marketing_operator grant.
 * Each case uses a fresh synthetic mailbox. No production identity is written.
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { PrismaClient } from "@prisma/client";

import { assertSafeTestDatabaseUrl } from "./safe-test-database-url.js";
import { grantStaffAdminCoc } from "./staff-admin-coc.js";
import { disableStaffPrincipal, provisionUnboundStaffPrincipal } from "./staff-enrollment.js";
import {
  grantMarketingOperator,
  revokeMarketingOperator,
  staffMarketingOperatorAllows,
} from "./staff-marketing-operator.js";
import { changeStaffAccess, revokeStaffAccess } from "./staff-team-management.js";

const integrationUrlRaw = process.env.SA360_TEST_DATABASE_URL?.trim() || "";
const runIntegration = Boolean(integrationUrlRaw);

function googleSub(): string {
  return `sub${randomBytes(12).toString("hex")}`;
}

function email(label: string): string {
  return `marketing.${label}.${randomBytes(4).toString("hex")}@lifeagentlaunch.com`;
}

async function bind(db: PrismaClient, staffPrincipalId: string, subject: string): Promise<void> {
  await db.staffPrincipal.update({
    where: { id: staffPrincipalId },
    data: { providerSubject: subject, emailVerified: true },
  });
}

async function person(db: PrismaClient, label: string): Promise<{ id: string; email: string; subject: string }> {
  const mailbox = email(label);
  const subject = googleSub();
  const created = await provisionUnboundStaffPrincipal({ email: mailbox, displayName: label }, db);
  if (!created.ok) throw new Error(created.code);
  await bind(db, created.staffPrincipalId, subject);
  return { id: created.staffPrincipalId, email: mailbox, subject };
}

describe("marketing_operator grant (local sa360_test)", { skip: !runIntegration }, () => {
  let db: PrismaClient;

  before(async () => {
    const url = assertSafeTestDatabaseUrl(integrationUrlRaw);
    db = new PrismaClient({ datasources: { db: { url } } });
  });

  after(async () => {
    if (db) await db.$disconnect();
  });

  it("grants, preserves across a role change, and clears on full revoke", async () => {
    const actor = await person(db, "actor");
    const target = await person(db, "target");
    const adminGrant = await grantStaffAdminCoc({ staffPrincipalId: actor.id, email: actor.email }, db);
    assert.equal(adminGrant.ok, true);

    assert.equal(await staffMarketingOperatorAllows({ staffPrincipalId: target.id }, db), "absent");
    const unbound = await grantMarketingOperator(
      { actorStaffPrincipalId: actor.id, staffPrincipalId: target.id, email: `${target.email}.other` },
      db
    );
    assert.deepEqual(unbound, { ok: false, code: "email_mismatch" });

    const granted = await grantMarketingOperator(
      { actorStaffPrincipalId: actor.id, staffPrincipalId: target.id, email: target.email },
      db
    );
    assert.equal(granted.ok, true);
    if (!granted.ok) return;
    assert.equal(granted.alreadyGranted, false);
    assert.equal(granted.grant.permission, "marketing_operator");
    const again = await grantMarketingOperator(
      { actorStaffPrincipalId: actor.id, staffPrincipalId: target.id, email: target.email },
      db
    );
    assert.equal(again.ok, true);
    if (!again.ok) return;
    assert.equal(again.alreadyGranted, true);
    assert.equal(await staffMarketingOperatorAllows({ staffPrincipalId: target.id }, db), "allowed");

    const manager = await person(db, "manager");
    const denied = await grantMarketingOperator(
      { actorStaffPrincipalId: manager.id, staffPrincipalId: target.id, email: target.email },
      db
    );
    assert.deepEqual(denied, { ok: false, code: "forbidden" });

    const changed = await changeStaffAccess(
      {
        actorStaffPrincipalId: actor.id,
        staffPrincipalId: target.id,
        email: target.email,
        accessLevel: "manager",
      },
      db
    );
    assert.equal(changed.ok, true);
    if (!changed.ok) return;
    assert.equal(changed.member.marketingOperator, true);
    assert.equal(changed.member.accessLevel, "manager");
    assert.equal(changed.member.permissions.some((permission) => permission === "admin_coc"), false);
    assert.equal(await staffMarketingOperatorAllows({ staffPrincipalId: target.id }, db), "allowed");

    const event = await db.staffManagementEvent.findFirst({
      where: { staffPrincipalId: target.id, detail: "marketing_operator_granted" },
      orderBy: { createdAt: "desc" },
    });
    assert.equal(event?.actorStaffPrincipalId, actor.id);
    assert.equal(event?.kind, "role_changed");

    const revokedAccess = await revokeStaffAccess(
      { actorStaffPrincipalId: actor.id, staffPrincipalId: target.id, email: target.email },
      db
    );
    assert.equal(revokedAccess.ok, true);
    if (!revokedAccess.ok) return;
    assert.equal(revokedAccess.member.marketingOperator, false);
    assert.equal(await staffMarketingOperatorAllows({ staffPrincipalId: target.id }, db), "absent");
    const row = await db.staffPermission.findFirst({
      where: { staffPrincipalId: target.id, permission: "marketing_operator" },
      orderBy: { createdAt: "desc" },
    });
    assert.equal(row?.status, "revoked");
  });

  it("a disabled principal keeps the row and loses the permission", async () => {
    const actor = await person(db, "disable-actor");
    const target = await person(db, "disable-target");
    assert.equal((await grantStaffAdminCoc({ staffPrincipalId: actor.id, email: actor.email }, db)).ok, true);
    assert.equal(
      (
        await grantMarketingOperator(
          { actorStaffPrincipalId: actor.id, staffPrincipalId: target.id, email: target.email },
          db
        )
      ).ok,
      true
    );
    await disableStaffPrincipal({ staffPrincipalId: target.id }, db);
    assert.equal(await staffMarketingOperatorAllows({ staffPrincipalId: target.id }, db), "absent");
    const explicit = await revokeMarketingOperator(
      { actorStaffPrincipalId: actor.id, staffPrincipalId: target.id, email: target.email },
      db
    );
    assert.equal(explicit.ok, true);
  });
});
