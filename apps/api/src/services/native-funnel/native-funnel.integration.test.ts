/**
 * Write-capable native funnel tests.
 *
 * These mutate rows, so they run only against the designated local test
 * database. `assertExplicitTestDatabaseTarget` (B03) fails closed when
 * SA360_TEST_DATABASE_URL is missing or disagrees with an ambient
 * DATABASE_URL, and the suite skips entirely when no test database is
 * configured rather than falling back to any other target.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";

import { prisma } from "../../lib/db.js";
import { assertExplicitTestDatabaseTarget } from "../../lib/safe-test-database-url.js";
import {
  archiveNativeFunnel,
  createNativeFunnel,
  duplicateNativeFunnel,
  listNativeFunnelDrafts,
  publishNativeFunnel,
  readNativeFunnel,
  readPublishedNativeFunnel,
  renameNativeFunnel,
  restoreNativeFunnelRevision,
  saveNativeFunnelDraft,
} from "./native-funnel.service.js";

const runIntegration = Boolean(process.env.SA360_TEST_DATABASE_URL?.trim());
const ACTOR = "ADMIN";

function suffix(): string {
  return randomUUID().slice(0, 8);
}

describe("Native funnel drafts", { skip: !runIntegration }, () => {
  const created: string[] = [];

  before(() => {
    const target = assertExplicitTestDatabaseTarget();
    assert.match(target.database, /test/i);
    assert.ok(["localhost", "127.0.0.1", "::1"].includes(target.host));
  });

  after(async () => {
    for (const sourceFunnelId of created) {
      await prisma.nativeFunnelAudit.deleteMany({ where: { sourceFunnelId } });
      await prisma.sourceFunnel.deleteMany({ where: { id: sourceFunnelId } });
    }
  });

  async function newFunnel(label: string) {
    const result = await createNativeFunnel(
      {
        name: `Native ${label}`,
        slug: `native-${label}-${suffix()}`,
        templateKey: "lal_basic_lead_capture",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(result.ok, `create ${label}: ${result.ok ? "" : result.message}`);
    created.push(result.funnel.sourceFunnelId);
    return result.funnel;
  }

  it("creates a draft that is unpublished, undelivered, and keyed by SourceFunnel.id", async () => {
    const funnel = await newFunnel("create");

    assert.equal(funnel.lifecycle, "draft");
    assert.equal(funnel.publiclyAccessible, false);
    assert.equal(funnel.leadDeliveryEnabled, false);
    assert.equal(funnel.publishedRevisionNumber, null);
    assert.equal(funnel.publicRoute, `/f/${funnel.slug}`);
    assert.equal(funnel.revision, 1);
    assert.equal(funnel.revisions.length, 1);

    const registry = await prisma.sourceFunnel.findUnique({
      where: { id: funnel.sourceFunnelId },
    });
    assert.ok(registry);
    assert.equal(registry.provider, "sa360_hosted");
    // SA360 is the provider: no external identity is invented and no public
    // host is chosen until that decision is made.
    assert.equal(registry.providerFunnelId, null);
    assert.equal(registry.parentUrlKey, null);
    assert.equal(registry.associationStatus, "unassociated");

    const audits = await prisma.nativeFunnelAudit.findMany({
      where: { nativeFunnelId: funnel.nativeFunnelId },
    });
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.action, "create");
    assert.equal(audits[0]?.actor, ACTOR);
  });

  it("saves and reloads a draft, and rejects markup without writing", async () => {
    const funnel = await newFunnel("save");

    const saved = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        content: {
          headline: "Veteran mortgage protection",
          subheadline: "A short plain-text line.",
          bodyCopy: ["First paragraph.", "Second paragraph."],
          ctaLabel: "Get a quote",
        },
        note: "First pass",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(saved.ok);
    assert.equal(saved.funnel.draft.headline, "Veteran mortgage protection");
    assert.equal(saved.funnel.revision, funnel.revision + 1);
    assert.equal(saved.funnel.revisions.length, 2);

    const reloaded = await readNativeFunnel(funnel.sourceFunnelId, prisma);
    assert.ok(reloaded.ok);
    assert.deepEqual(reloaded.funnel.draft, saved.funnel.draft);
    assert.equal(reloaded.funnel.revision, saved.funnel.revision);

    const rejected = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: saved.funnel.revision,
        content: { ...saved.funnel.draft, headline: "<script>steal()</script>" },
        actor: ACTOR,
      },
      prisma
    );
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.status, 400);
    assert.equal(rejected.code, "invalid_content");
    assert.equal(JSON.stringify(rejected.issues ?? []).includes("steal"), false);

    const unchanged = await readNativeFunnel(funnel.sourceFunnelId, prisma);
    assert.ok(unchanged.ok);
    assert.equal(unchanged.funnel.revision, saved.funnel.revision);
    assert.deepEqual(unchanged.funnel.draft, saved.funnel.draft);
  });

  it("renames without touching the route, identity, or attribution", async () => {
    const funnel = await newFunnel("rename");
    const renamed = await renameNativeFunnel(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        name: "Renamed vet offer",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(renamed.ok);
    assert.equal(renamed.funnel.name, "Renamed vet offer");
    assert.equal(renamed.funnel.slug, funnel.slug);
    assert.equal(renamed.funnel.publicRoute, funnel.publicRoute);
    assert.deepEqual(renamed.funnel.attribution, funnel.attribution);
  });

  it("isolates a duplicate: new identity, new route, own content, own scheduling and attribution", async () => {
    const source = await newFunnel("origin");
    const edited = await saveNativeFunnelDraft(
      {
        sourceFunnelId: source.sourceFunnelId,
        expectedRevision: source.revision,
        content: {
          headline: "Original headline",
          subheadline: "Original subheadline.",
          bodyCopy: ["Original paragraph."],
          ctaLabel: "Original CTA",
        },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(edited.ok);
    const published = await publishNativeFunnel(
      {
        sourceFunnelId: source.sourceFunnelId,
        expectedRevision: edited.funnel.revision,
        note: "Original publish",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(published.ok);

    const duplicate = await duplicateNativeFunnel(
      { sourceFunnelId: source.sourceFunnelId, actor: ACTOR },
      prisma
    );
    assert.ok(duplicate.ok, duplicate.ok ? "" : duplicate.message);
    created.push(duplicate.funnel.sourceFunnelId);
    const copy = duplicate.funnel;

    assert.notEqual(copy.sourceFunnelId, source.sourceFunnelId);
    assert.notEqual(copy.nativeFunnelId, source.nativeFunnelId);
    assert.notEqual(copy.slug, source.slug);
    assert.notEqual(copy.publicRoute, published.funnel.publicRoute);
    assert.equal(copy.duplicatedFromSourceFunnelId, source.sourceFunnelId);

    // Unpublished, no delivery, not publicly reachable.
    assert.equal(copy.lifecycle, "draft");
    assert.equal(copy.publishedRevisionNumber, null);
    assert.equal(copy.published, null);
    assert.equal(copy.publishedAt, null);
    assert.equal(copy.leadDeliveryEnabled, false);
    assert.equal(copy.publiclyAccessible, false);

    // Independent scheduling association and attribution identity.
    assert.equal(copy.scheduling.sourceFunnelId, copy.sourceFunnelId);
    assert.notEqual(copy.scheduling.sourceFunnelId, source.scheduling.sourceFunnelId);
    assert.notEqual(copy.scheduling.adminEndpoint, source.scheduling.adminEndpoint);
    assert.notEqual(copy.attribution.sourceCampaignId, source.attribution.sourceCampaignId);
    assert.equal(copy.attribution.sourceFunnelId, copy.sourceFunnelId);
    assert.equal(copy.attribution.countsAvailable, false);

    // Content copied, then independent.
    assert.equal(copy.draft.headline, "Original headline");
    const copyEdited = await saveNativeFunnelDraft(
      {
        sourceFunnelId: copy.sourceFunnelId,
        expectedRevision: copy.revision,
        content: { ...copy.draft, headline: "Copy headline" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(copyEdited.ok);
    const sourceAfter = await readNativeFunnel(source.sourceFunnelId, prisma);
    assert.ok(sourceAfter.ok);
    assert.equal(sourceAfter.funnel.draft.headline, "Original headline");
    assert.equal(sourceAfter.funnel.published?.headline, "Original headline");

    // The source's revision history is not shared with the copy.
    assert.equal(copy.revisions.length, 1);
    assert.ok(sourceAfter.funnel.revisions.length > 1);

    // Scheduling values live on B01's contract, so this table stores none to copy.
    const columns = await prisma.$queryRaw<{ column_name: string }[]>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'NativeFunnel'
    `;
    const names = columns.map((column) => column.column_name.toLowerCase());
    assert.equal(
      names.some((name) => name.includes("scheduling") || name.includes("cta")),
      false
    );
  });

  it("refuses a route collision and a duplicate reusing the source route", async () => {
    const first = await newFunnel("collide");
    const taken = await createNativeFunnel(
      {
        name: "Collides",
        slug: first.slug,
        templateKey: "lal_basic_lead_capture",
        actor: ACTOR,
      },
      prisma
    );
    assert.equal(taken.ok, false);
    if (taken.ok) return;
    assert.equal(taken.status, 409);
    assert.equal(taken.code, "slug_taken");

    const sameRoute = await duplicateNativeFunnel(
      { sourceFunnelId: first.sourceFunnelId, requestedSlug: first.slug, actor: ACTOR },
      prisma
    );
    assert.equal(sameRoute.ok, false);
    if (sameRoute.ok) return;
    assert.equal(sameRoute.status, 400);
    assert.equal(sameRoute.code, "invalid_slug");

    const reserved = await createNativeFunnel(
      {
        name: "Reserved",
        slug: "/get-started",
        templateKey: "lal_basic_lead_capture",
        actor: ACTOR,
      },
      prisma
    );
    assert.equal(reserved.ok, false);
    if (!reserved.ok) assert.equal(reserved.code, "invalid_slug");

    const onlyOne = await prisma.nativeFunnel.count({ where: { slug: first.slug } });
    assert.equal(onlyOne, 1);
  });

  it("lets only the first of two concurrent edits win", async () => {
    const funnel = await newFunnel("concurrent");

    const [left, right] = await Promise.all([
      saveNativeFunnelDraft(
        {
          sourceFunnelId: funnel.sourceFunnelId,
          expectedRevision: funnel.revision,
          content: { ...funnel.draft, headline: "Left edit" },
          actor: ACTOR,
        },
        prisma
      ),
      saveNativeFunnelDraft(
        {
          sourceFunnelId: funnel.sourceFunnelId,
          expectedRevision: funnel.revision,
          content: { ...funnel.draft, headline: "Right edit" },
          actor: ACTOR,
        },
        prisma
      ),
    ]);

    const winners = [left, right].filter((result) => result.ok);
    const losers = [left, right].filter((result) => !result.ok);
    assert.equal(winners.length, 1, "exactly one concurrent edit may win");
    assert.equal(losers.length, 1);
    const loser = losers[0];
    assert.ok(loser && !loser.ok);
    if (!loser || loser.ok) return;
    assert.equal(loser.status, 409);
    assert.equal(loser.code, "revision_mismatch");
    assert.equal(loser.revision, funnel.revision);

    const stored = await readNativeFunnel(funnel.sourceFunnelId, prisma);
    assert.ok(stored.ok);
    assert.equal(stored.funnel.revision, funnel.revision + 1);
    const winner = winners[0];
    assert.ok(winner?.ok);
    assert.equal(stored.funnel.draft.headline, winner.funnel.draft.headline);
    // The losing write appended nothing.
    assert.equal(stored.funnel.revisions.length, 2);
  });

  it("serves an immutable published revision and ignores later draft edits", async () => {
    const funnel = await newFunnel("publish");
    const saved = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        content: {
          headline: "Published headline",
          subheadline: "Published subheadline.",
          bodyCopy: ["Published paragraph."],
          ctaLabel: "Published CTA",
        },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(saved.ok);

    const beforePublish = await readPublishedNativeFunnel(funnel.slug, prisma);
    assert.equal(beforePublish.ok, false, "a draft route is never publicly readable");
    if (!beforePublish.ok) assert.equal(beforePublish.status, 404);

    const published = await publishNativeFunnel(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: saved.funnel.revision,
        note: "Go live",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(published.ok);
    assert.equal(published.funnel.lifecycle, "published");
    assert.equal(published.funnel.publiclyAccessible, true);
    const publishedRevision = published.funnel.publishedRevisionNumber;
    assert.ok(publishedRevision);

    const live = await readPublishedNativeFunnel(funnel.slug, prisma);
    assert.ok(live.ok);
    assert.equal(live.funnel.content.headline, "Published headline");
    assert.equal(live.funnel.leadDeliveryEnabled, false);
    assert.equal(live.funnel.attribution.sourceCampaignId, `sa360_funnel:${funnel.slug}`);

    const editedAfterPublish = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: published.funnel.revision,
        content: { ...saved.funnel.draft, headline: "Draft after publish" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(editedAfterPublish.ok);

    const stillLive = await readPublishedNativeFunnel(funnel.slug, prisma);
    assert.ok(stillLive.ok);
    assert.equal(stillLive.funnel.content.headline, "Published headline");
    assert.equal(stillLive.funnel.publishedRevisionNumber, publishedRevision);

    const revisionRow = await prisma.nativeFunnelRevision.findUnique({
      where: {
        nativeFunnelId_revisionNumber: {
          nativeFunnelId: funnel.nativeFunnelId,
          revisionNumber: publishedRevision,
        },
      },
    });
    assert.ok(revisionRow);
    assert.equal((revisionRow.content as { headline: string }).headline, "Published headline");
    assert.equal(revisionRow.kind, "publish");
  });

  it("restores a prior revision into the draft without rewriting history", async () => {
    const funnel = await newFunnel("restore");
    const first = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        content: { headline: "Version one", subheadline: "", bodyCopy: [], ctaLabel: "One" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(first.ok);
    const firstRevision = first.funnel.revisions[0]?.revisionNumber;
    assert.ok(firstRevision);

    const second = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: first.funnel.revision,
        content: { headline: "Version two", subheadline: "", bodyCopy: [], ctaLabel: "Two" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(second.ok);
    assert.equal(second.funnel.draft.headline, "Version two");

    const restored = await restoreNativeFunnelRevision(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: second.funnel.revision,
        revisionNumber: firstRevision,
        note: "Back to one",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(restored.ok, restored.ok ? "" : restored.message);
    assert.equal(restored.funnel.draft.headline, "Version one");
    const latest = restored.funnel.revisions[0];
    assert.equal(latest?.kind, "restore");
    assert.equal(latest?.restoredFrom, firstRevision);

    // The restored-from revision still holds its own content.
    const original = await prisma.nativeFunnelRevision.findUnique({
      where: {
        nativeFunnelId_revisionNumber: {
          nativeFunnelId: funnel.nativeFunnelId,
          revisionNumber: firstRevision,
        },
      },
    });
    assert.equal((original?.content as { headline: string }).headline, "Version one");

    const unknown = await restoreNativeFunnelRevision(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: restored.funnel.revision,
        revisionNumber: 9999,
        actor: ACTOR,
      },
      prisma
    );
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.equal(unknown.code, "unknown_revision");
  });

  it("takes an archived funnel off the public route and refuses further edits", async () => {
    const funnel = await newFunnel("archive");
    const saved = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        content: { headline: "Archive me", subheadline: "", bodyCopy: [], ctaLabel: "Go" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(saved.ok);
    const published = await publishNativeFunnel(
      { sourceFunnelId: funnel.sourceFunnelId, expectedRevision: saved.funnel.revision, actor: ACTOR },
      prisma
    );
    assert.ok(published.ok);
    const live = await readPublishedNativeFunnel(funnel.slug, prisma);
    assert.ok(live.ok);

    const archived = await archiveNativeFunnel(
      { sourceFunnelId: funnel.sourceFunnelId, expectedRevision: published.funnel.revision, actor: ACTOR },
      prisma
    );
    assert.ok(archived.ok);
    assert.equal(archived.funnel.lifecycle, "archived");
    assert.equal(archived.funnel.publiclyAccessible, false);
    assert.ok(archived.funnel.archivedAt);

    const gone = await readPublishedNativeFunnel(funnel.slug, prisma);
    assert.equal(gone.ok, false);
    if (!gone.ok) assert.equal(gone.status, 404);

    const blocked = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: archived.funnel.revision,
        content: { headline: "Should not save", subheadline: "", bodyCopy: [], ctaLabel: "No" },
        actor: ACTOR,
      },
      prisma
    );
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, "archived");

    const hidden = await listNativeFunnelDrafts({}, prisma);
    assert.ok(hidden.ok);
    assert.equal(
      hidden.funnels.some((item) => item.sourceFunnelId === funnel.sourceFunnelId),
      false
    );
    const withArchived = await listNativeFunnelDrafts({ includeArchived: true }, prisma);
    assert.ok(withArchived.ok);
    assert.ok(
      withArchived.funnels.some((item) => item.sourceFunnelId === funnel.sourceFunnelId)
    );
  });

  it("never turns lead delivery on and never writes an intake or routing row", async () => {
    const funnel = await newFunnel("delivery");
    const saved = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        content: { headline: "No delivery", subheadline: "", bodyCopy: [], ctaLabel: "Go" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(saved.ok);
    const published = await publishNativeFunnel(
      { sourceFunnelId: funnel.sourceFunnelId, expectedRevision: saved.funnel.revision, actor: ACTOR },
      prisma
    );
    assert.ok(published.ok);

    const row = await prisma.nativeFunnel.findUnique({
      where: { sourceFunnelId: funnel.sourceFunnelId },
    });
    assert.equal(row?.leadDeliveryEnabled, false);

    const leadEvents = await prisma.sourceLeadEvent.count({
      where: { sourceCampaignId: funnel.attribution.sourceCampaignId },
    });
    assert.equal(leadEvents, 0, "publishing a native funnel creates no lead event");

    const bindings = await prisma.clientCampaignSourceBinding.count({
      where: { sourceFunnelId: funnel.sourceFunnelId },
    });
    assert.equal(bindings, 0, "a native funnel is not bound to a campaign by publishing");

    // The database refuses an attempt to flip delivery on directly.
    await assert.rejects(
      prisma.nativeFunnel.update({
        where: { sourceFunnelId: funnel.sourceFunnelId },
        data: { leadDeliveryEnabled: true },
      })
    );
  });

  it("keeps an append-only audit row for every accepted write", async () => {
    const funnel = await newFunnel("audit");
    const saved = await saveNativeFunnelDraft(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: funnel.revision,
        content: { headline: "Audit me", subheadline: "", bodyCopy: [], ctaLabel: "Go" },
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(saved.ok);
    const renamed = await renameNativeFunnel(
      {
        sourceFunnelId: funnel.sourceFunnelId,
        expectedRevision: saved.funnel.revision,
        name: "Audited funnel",
        actor: ACTOR,
      },
      prisma
    );
    assert.ok(renamed.ok);
    const published = await publishNativeFunnel(
      { sourceFunnelId: funnel.sourceFunnelId, expectedRevision: renamed.funnel.revision, actor: ACTOR },
      prisma
    );
    assert.ok(published.ok);

    const audits = await prisma.nativeFunnelAudit.findMany({
      where: { nativeFunnelId: funnel.nativeFunnelId },
      orderBy: { createdAt: "asc" },
    });
    assert.deepEqual(
      audits.map((audit) => audit.action),
      ["create", "save_draft", "rename", "publish"]
    );
    for (const audit of audits) {
      assert.equal(audit.sourceFunnelId, funnel.sourceFunnelId);
      assert.equal(audit.actor, ACTOR);
    }
  });
});
