# Native funnel engine — deferral and implementation handoff

Date: 30 November 2026
Status: **DEFERRED.** Potential future SA360 consumer-facing funnel infrastructure. Not required
for the current LAL B2B website marketing objectives.
Branch: `feat/w49-native-funnel-engine` (preserved, not merged, not deleted)
Draft PR: #395
Contracts: `native_funnel_v1` (`packages/shared/src/native-funnel.ts`,
`packages/shared/src/native-funnel-attribution.ts`)
Design rationale: `NATIVE_FUNNEL_V1.md` in this directory

## Why this is deferred

B06's independent audit established that the separate LAL marketing website already has Payload
CMS, editable landing content, dynamic funnel routes, per-funnel scheduling URLs, Google staff
authentication, scoped editor permissions, and prospect submissions with attribution. That website
is the designated B2B marketing platform. SA360 stays the consumer lead generation, fulfillment and
commerce platform.

This engine was built to give SA360 operators editable, revisioned, LAL-hosted funnel pages. For
**B2B marketing** that is now duplicate capability and should not ship. For **consumer-facing
insurance funnels** — SA360's actual domain — the same machinery is still the only SA360-native
option, because the marketing website is not a consumer lead intake platform and LeadCapture
remains an external provider SA360 cannot safely automate.

Nothing is deleted or reverted. Everything stays on the branch behind two flags that are off.

## 1. Schema and migration inventory

One migration directory was added. Nothing else in `prisma/migrations` was touched.

| Item | Value |
| --- | --- |
| Migration | `prisma/migrations/20261130190000_native_funnel_drafts/migration.sql` |
| Size | 175 lines, two transactions |
| Applied to | `127.0.0.1/sa360` and `127.0.0.1/sa360_test` only |
| Applied to production or any remote database | **No** |
| Re-run behaviour | Idempotent no-op (`IF NOT EXISTS` / guarded constraint swap) |
| Prisma schema delta | `prisma/schema.prisma`, +94 lines |

### What the migration changes

**One pre-existing object is altered.** `SourceLeadProvider` gains the value `sa360_hosted`, and the
`SourceFunnel_provider_identity_present_check` constraint is widened by one disjunct:

```sql
ALTER TYPE "SourceLeadProvider" ADD VALUE IF NOT EXISTS 'sa360_hosted';   -- transaction 1

-- transaction 2
ALTER TABLE "SourceFunnel" DROP CONSTRAINT "SourceFunnel_provider_identity_present_check";
ALTER TABLE "SourceFunnel" ADD CONSTRAINT "SourceFunnel_provider_identity_present_check"
  CHECK (
    "provider" = 'sa360_hosted'::"SourceLeadProvider"
    OR ("providerFunnelId" IS NOT NULL AND btrim("providerFunnelId") <> '')
    OR ("parentUrlKey" IS NOT NULL AND btrim("parentUrlKey") <> '')
  );
```

The constraint is strictly wider, so every existing row still satisfies the original two disjuncts
and no backfill is needed. Two transactions are required because `ALTER TYPE ... ADD VALUE` cannot
be *used* in the transaction that adds it, and Prisma sends migration files unwrapped.

**Three new tables**, none referenced by any pre-existing table:

| Table | Columns of note | Guarantee |
| --- | --- | --- |
| `NativeFunnel` | `sourceFunnelId` unique FK, `slug` unique, `revision`, `draftContent`, `publishedRevisionNumber`, `leadDeliveryEnabled` | one row per native funnel; `revision` is the optimistic-concurrency token |
| `NativeFunnelRevision` | `(nativeFunnelId, revisionNumber)` unique, `content`, `kind`, `restoredFrom` | append-only; a published revision is never rewritten |
| `NativeFunnelAudit` | `sourceFunnelId` (**not** a FK), `action`, `actor`, `beforeJson`, `afterJson` | append-only; a registry delete cannot rewrite history (same choice as `SourceFunnelLeadTypeAudit`) |

**CHECK constraints carry the invariants**, so they hold even if application code is wrong:

- `NativeFunnel_leadDelivery_chk CHECK ("leadDeliveryEnabled" = false)` — the database refuses to
  let anything turn delivery on. Enabling it is a future migration plus a reviewed decision.
- `NativeFunnel_slug_chk` — `^[a-z0-9][a-z0-9-]{1,62}$`.
- `NativeFunnel_publish_state_chk`, `NativeFunnel_archive_state_chk` — a funnel cannot claim to be
  published without a published revision or archived without an archive timestamp.
- `NativeFunnel_templateKey_chk`, `NativeFunnelRevision_kind_chk`, `NativeFunnelAudit_action_chk` —
  closed vocabularies.

### What the schema deliberately does not contain

- No scheduling column. That stays on `SourceFunnelOperatorSettings` (B01).
- No Aged Vet Leads landing copy. That stays on `landing_content_v1` (B02).
- No `SourceLeadSystem` value. Native intake would need one; it is not added.
- No submissions, analytics, delivery receipts, routing bindings, or credentials.

### If the decision is to unwind the schema

1. Unset both flags (no data change). This alone closes every surface.
2. Revert the branch's commits. The three tables stay and are inert; `SourceFunnel.nativeFunnel` becomes
   an unused optional relation.
3. Dropping the three tables is safe once no `NativeFunnel` row exists. The widened CHECK can be
   narrowed again once no `provider = 'sa360_hosted'` `SourceFunnel` row exists. The enum value
   cannot be dropped by `ALTER TYPE`, which is why it was made additive and is harmless to leave.

## 2. Feature flag inventory

Both flags are off by default and both require the **exact** string `true`. Any other value —
including `"TRUE"`, `"1"`, `" true"` — leaves the surface closed.

| Flag | Opens | Default | Verified off |
| --- | --- | --- | --- |
| `SA360_NATIVE_FUNNEL_DRAFTS_ENABLED` | the nine `/admin/v1/native-funnels...` routes | off | route tests for `undefined`, `"false"`, `"1"`, `"TRUE"`; live probe in `flags-off-surface-check.log` |
| `SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED` | `GET /public/v1/native-funnels/:slug` and the Next.js `/f/{slug}` route | off | same, plus a test that the drafts flag alone does not open the public read |

Neither flag is set in `.cursor/environment.json`, any committed `.env`, or any deployment config in
this repository. They were set only as shell exports for the local walkthrough.

With the drafts flag off, admin routes answer `404 native_funnel_drafts_disabled` *after*
authentication, so route knowledge alone reveals nothing. With the public flag off, the Next.js
loader makes no request at all and `/f/...` is not on the public-hostname allowlist — it falls
through to the password gate like any unknown path.

**No third capability exists.** Lead delivery has no flag because it has no code path: the column is
pinned false by a database constraint.

## 3. Dependencies

### B01 — `feat/w49-funnel-settings`, PR #387, `lal_funnel_operator_settings_v1`

Owns `SourceFunnelOperatorSettings`: the per-funnel scheduling URL and CTA destination.

- **This engine stores no scheduling data.** `NativeFunnel.sourceFunnelId` is the same key B01 is
  keyed by, so the association is structural and a duplicate gets its own scheduling row by
  construction rather than by application logic.
- The DTO reports the association as
  `{ contractVersion: "lal_funnel_operator_settings_v1", sourceFunnelId, persistence: "delegated_to_b01", adminEndpoint: "/admin/v1/source-funnels/{id}/operator-settings", storeAvailable: false }`.
  `storeAvailable` becomes true only when B01's store is present.
- **Expected merge conflict:** both changes register a `/public/v1` route block in the same place in
  `apps/api/src/app.ts`. Resolve by keeping both registrations.
- Direction of dependency: this engine reads nothing from B01 today and B01 reads nothing from it.
  Either can merge first.

### B03 — `feat/w49-funnel-management`, PR #392, `funnel_management_v1`

This branch is **based on** B03, not on `master`. B03 must merge first or this PR must be rebased.

- Reused from B03: `normalizeManagedPublicRoute` (one definition of a legal `/f/{slug}`),
  `FUNNEL_DUPLICATION_FORBIDDEN` (the duplicate-never-copies list, re-exported unchanged so the
  planner and the persistence path cannot drift), `FUNNEL_CTA_LABEL_MAX_LENGTH`,
  `FUNNEL_OPERATOR_SETTINGS_CONTRACT_VERSION`, and the explicit test-database guard
  (`assertExplicitTestDatabaseTarget`).
- B03's ADR-2026-11-30 named "approval to add a `SourceFunnel`-keyed content revision table" as the
  one thing that would reopen its decision. This engine is that table. With the engine deferred,
  B03's conclusion stands unchanged.

### B05 — `feat/w49-marketing-operator-access`, PR #394, `marketing_operator_access_v1`

Owns the `marketing_operator` StaffPermissionKey and the allowlist of admin paths it may call.

- **This engine does not create or grant that permission.** It retains the existing Admin C.O.C.
  admin gate, as B03 recommended.
- B05's allowlist does **not** include `/admin/v1/native-funnels...`. B05 installs an `onRequest`
  hook that applies to every `/admin/v1/` path, so once B05 merges, a `marketing_operator`
  assertion presented to a native funnel route is refused with `403 forbidden`. That is the correct
  default and needs no change from this side.
- Adding native funnel paths to B05's `READS` / `DRAFT_WRITES` / `PUBLISH_WRITES` would be a
  deliberate follow-up in B05's file, reviewed on its own. Note that B05's capability list already
  names `manage_funnel_drafts`, `preview`, `duplicate` and `view_attribution`, so the intent exists;
  only the path entries do not.

### Other lanes

| Lane | Relationship |
| --- | --- |
| B02 (#388, `landing_content_v1`) | Aged Vet Leads copy stays entirely on B02's `AdminRuntimeSetting` document. A route test asserts this engine never references it. No overlap, no conflict. |
| B06 | Owns the marketing host decision and the website audit that deferred this work. `/f/{slug}` is a path, not a host; nothing here assumes `portal.lifeagentlaunch.com`. |
| A01 | Owns attribution. `native-funnel-attribution.ts` is a proposal for that review and is called from no request path. |
| Auth/Account lane | Owns `prisma/schema.prisma` migrations under the parallel-work model. This migration was individually authorized by the task and still wants that lane's review of the widened CHECK. |
| Cross-lane edit made | One line in `apps/api/src/services/client-onboarding-v2/google-only-quarantine.ts`, adding `sa360_hosted` to `PRODUCTION_INTAKE_PROVIDERS`. That list documents itself as "every `SourceLeadProvider` value the current schema can store"; leaving it stale would let `operatorOwnedIntake` misclassify production intake as operator-owned test data. A new drift-guard test asserts the list and the enum stay in step. |

## 4. What overlaps the separate LAL marketing website

Per B06's audit, these parts of this engine are **duplicate capability for B2B marketing** and
should not be revived for that purpose:

| This engine | Website equivalent |
| --- | --- |
| `NativeFunnel` / `NativeFunnelRevision` draft and revision store | Payload CMS documents and versions |
| Admin C.O.C. copy editor with desktop and mobile preview | Payload admin editing and preview |
| `/f/{slug}` public rendering | the website's dynamic funnel routes |
| Delegated per-funnel scheduling association | per-funnel scheduling URLs on the website |
| Admin C.O.C. admin gate on the operator surface | Google staff authentication and scoped editor permissions |
| `native-funnel-attribution.ts` as a B2B prospect contract | website prospect submissions and attribution |

The overlap is in the **authoring and publishing** layer. That is exactly the layer a CMS is good
at and the layer this engine spent most of its code on.

## 5. What remains reusable for consumer-facing insurance funnels

These parts are SA360-specific and have no website equivalent, because the website is not a
consumer lead intake or commerce platform:

1. **`SourceFunnel`-keyed identity for a self-hosted funnel.** The widened identity CHECK and the
   `sa360_hosted` provider value let a funnel SA360 serves itself be a first-class row in the same
   registry that already carries LeadCapture and Meta funnels. Every downstream SA360 system —
   routing, inventory, commerce, client campaign bindings — already joins on `SourceFunnel.id`.
   This is the single most valuable piece and the hardest to redo.

2. **Duplicate isolation as a guarantee rather than a convention.** A duplicate gets a new identity,
   a new route, its own content, its own scheduling row, its own attribution identity, unpublished
   status, and delivery off, and copies no submissions, analytics, receipts, routing associations,
   or credentials. This is regression-tested at the database level, not just asserted in a DTO.
   Consumer funnels are duplicated constantly (per state, per offer, per media source), so this
   property is directly load-bearing for the consumer use case.

3. **Optimistic concurrency and append-only revisions.** `revision` on every write, a 409 that
   reports the current value instead of overwriting, and revisions that are never rewritten or
   pruned. For a consumer funnel this is what makes a published page legally reconstructible: you
   can prove what copy a specific lead saw.

4. **The attribution contract.** `sourceProvider = sa360_hosted`, `sourceType = lead_form`, a
   funnel-scoped `sa360_funnel:{slug}` key for both `sourceRouteKey` and `sourceCampaignId`, and a
   conversion key based on `SourceFunnel.id` so a rename cannot re-point history. This is the piece
   that would let native consumer leads flow into the existing routing engine without a second
   identity scheme.

5. **Two-flag dark-launch discipline.** Separate flags for staff authoring and public rendering,
   with a test proving one does not imply the other. A consumer funnel going live by accident is a
   compliance event, not a cosmetic bug.

6. **Plain-text-only content validation.** Rejects `<`, `>`, `&`, control characters,
   `javascript:`, `data:`, `vbscript:`, `&#`, and never echoes the rejected string back. A
   consumer-facing page edited by non-engineers needs exactly this.

7. **The public rendering surface being provably inert.** `NativeFunnelSurface` is one component
   shared by the operator preview and the public route, and a test asserts the rendered markup
   contains zero `form`, `input`, `textarea`, `select`, `button` and `a` elements. That is the
   honest starting point for adding a consumer form: today the page collects nothing, and the test
   says so.

## 6. Could this support native consumer lead capture without LeadCapture?

**Yes, architecturally — the identity, revision, isolation and attribution foundations are the hard
part and they are done. What is missing is the intake half, and most of what is missing is not
engineering.**

What already holds:

- A consumer funnel can exist as a `SourceFunnel` with no external provider.
- A published revision is immutable, so the exact copy a lead saw is recoverable.
- Attribution keys are funnel-scoped and survive renames, so per-funnel lead quality is measurable.
- Delivery cannot be switched on by mistake.

What is categorically absent (by design, and **not implemented**):

- There is no submission endpoint. `/f/{slug}` is a read.
- There is no form, no field schema, no validation of consumer input, no spam or bot defence.
- There is no consent capture, TCPA disclosure, or consent audit trail.
- There is no `SourceLeadSystem` value, so no `SourceLeadEvent` can be written for a native funnel.
- No lead ever reaches routing, because delivery is pinned off per funnel and binding to a client
  campaign still runs through the existing operator review path.

The honest summary: this is a **publishing engine with a correct identity model**, not a lead
capture system. Turning it into one is a new project that would reuse this foundation rather than
extend it incrementally.

## 7. Remaining requirements for native consumer lead capture — documented, not implemented

Grouped by what blocks what. Nothing below is built, and nothing below should be started while the
engine is on HOLD.

### A. Decisions that are not engineering (and gate everything else)

1. **Compliance sign-off on native consumer lead capture.** TCPA / express written consent copy,
   where consent text is versioned (it must be tied to the immutable published revision), how
   consent is proven later, and who owns that copy. This is the real gate.
2. **Which domain consumer funnels are served on**, and whether SA360 should serve consumer
   marketing pages at all given the website split. Until then `/f/{slug}` stays `noindex`.
3. **Whether SA360 should own consumer funnel authoring**, or whether consumer pages should also
   live in the website CMS with SA360 owning only intake and attribution. That choice decides
   whether sections 5.1–5.4 or the whole engine is the reusable part.
4. **Data retention and PII handling** for native submissions, including what the revision and audit
   tables may and may not contain.

### B. Schema work (Auth/Account lane owns the migration)

5. A `SourceLeadSystem` value — proposed name `sa360_native_funnel` (already named in
   `NATIVE_FUNNEL_INTAKE_BLOCKERS`, deliberately not added).
6. A field-schema store: which consumer fields a given funnel collects, versioned alongside content
   so a submission can be interpreted against the schema in force when it was made.
7. A consent record, tied to `(sourceFunnelId, publishedRevisionNumber)`.
8. Dropping `NativeFunnel_leadDelivery_chk` and replacing it with a reviewed per-funnel delivery
   gate, if delivery is ever to be enabled from a native funnel.

### C. API work

9. A public submission endpoint with its own flag, rate limiting, bot defence, and idempotency.
10. A native intake adapter that writes `SourceLeadEvent` using the existing
    `nativeFunnelSubmissionAttribution` shape. The projection function exists; the adapter does not.
11. Conversion recording against `nativeFunnelConversionAttribution`, coordinated with A01.
12. Per-funnel performance counts. Every contract in this engine returns `countsAvailable: false`
    today, deliberately.

### D. Rendering work

13. A real form on the public surface: fields, client and server validation, accessible error
    states, consent checkbox, and a thank-you state. The shared surface component is currently
    asserted to contain no interactive elements, so that test is the thing to change first and
    deliberately.
14. A CTA that resolves to the funnel's scheduling destination, which means reading B01's store at
    render time.

### E. Authorization work

15. Native funnel paths added to B05's allowlist if operators other than Admin C.O.C. admins are to
    manage consumer funnels.

### F. Operational work

16. The migration applied to a real environment, after the Auth/Account lane reviews the widened
    CHECK.
17. Monitoring for a public consumer page: error rates, submission success, abandoned sessions.

## 8. Estimated remaining implementation effort

Characterized by surface and risk rather than calendar time, per project convention.

| Phase | Subsystems touched | Invasiveness | Risk |
| --- | --- | --- | --- |
| Revive as-is for consumer authoring | none beyond this branch — rebase, apply migration, enable the drafts flag | none; the code exists | low; both flags gate it |
| Add consumer field schema + consent | `prisma/schema.prisma` (2 new tables, 1 constraint drop), `packages/shared` contract, API service and routes, admin editor | moderate; additive tables, but the editor grows a second document type and the shared contract version must move to `native_funnel_v2` | moderate; the content model stops being four plain-text fields, which is the main assumption this engine is built on |
| Public form + submission endpoint | `apps/admin-coc` public route and a new client component, new public API route, rate limiting, bot defence | substantial; this is the first public write surface SA360 would own, so it needs its own threat model | **high**; a public unauthenticated write on a consumer page, plus consent correctness |
| Native intake into routing | new intake adapter in `apps/api`, one `SourceLeadSystem` enum value, coordination with A01 | moderate in code; the projection contract already exists and is tested | **high**; it is the first write into `SourceLeadEvent` from an SA360-owned surface, and misattribution corrupts client routing and billing |
| Delivery enablement | drop a CHECK constraint, per-funnel delivery gate, client campaign binding flow | small in code | **highest**; this is live lead delivery to paying clients |

The ordering matters more than the sizing: phases 2 and 3 are blocked on the compliance and domain
decisions in section 7.A, and phase 5 should not be scoped at all until phases 3 and 4 have run
against synthetic traffic.

Two cheap pieces are worth noting because they are nearly free if the engine is revived: the
operator interface and the public rendering path are complete and tested, and the identity and
attribution foundations need no further design work.

## 9. Development migrations and persistent test records

### Migrations

| Database | Host | Migration applied | Notes |
| --- | --- | --- | --- |
| `sa360` | `127.0.0.1:5432` | yes | local Cloud Agent dev database |
| `sa360_test` | `127.0.0.1:5432` | yes | local test database, via the environment's start script |
| any remote / staging / production | — | **no** | never contacted |

`prisma migrate deploy`, `migrate dev`, `db push` and `studio` were never run against anything but
those two localhost databases. The repository `.env` contains localhost-only URLs generated by
`scripts/cloud-agent-install.sh`.

### Persistent records created

**Local dev database `127.0.0.1/sa360`** — left in place from the UI walkthrough so the next person
can keep testing:

| Table | Rows | Content |
| --- | --- | --- |
| `SourceFunnel` (`provider = 'sa360_hosted'`) | 2 | `native-funnel-demo`, `native-funnel-demo-copy` |
| `NativeFunnel` | 2 | one archived, one draft duplicate; `leadDeliveryEnabled = false` on both |
| `NativeFunnelRevision` | 6 | synthetic marketing copy only |
| `NativeFunnelAudit` | 7 | create, duplicate, save_draft, rename, publish, restore, archive |
| `SourceLeadEvent` | 0 | **no lead event was created by any of this** |

All content is synthetic placeholder copy written for the demo. No consumer PII, no credentials, no
client data. To clear it:

```sql
DELETE FROM "NativeFunnelAudit";
DELETE FROM "NativeFunnelRevision";
DELETE FROM "NativeFunnel";
DELETE FROM "SourceFunnel" WHERE provider = 'sa360_hosted';
```

**Local test database `127.0.0.1/sa360_test`** — currently 0 native funnel rows and 0
`sa360_hosted` `SourceFunnel` rows. Integration tests create and clean up their own fixtures
through B03's `assertExplicitTestDatabaseTarget()` guard, which refuses any host that is not
`localhost` / `127.0.0.1` / `::1` and any database name without "test" in it.

**No production or shared development database was written to, and no write-capable test was ever
pointed at one.**

### Transient local processes

Two API dev servers (ports 3101 with flags on, 3102 with flags off) and one Next.js dev server
(port 3111) were started for the walkthrough and the flags-off probe. They hold no state beyond the
local database rows listed above and are safe to stop.

## 10. Test and build results at the point of deferral

Head: `c6ef9736c5764e4618e59861568c46b6699b79dc`. Baseline compared against: `master` at
`7d7dcc8e7abb3af5865319b1deca3140ca1baa5a`.

| Run | Result |
| --- | --- |
| `pnpm --filter @sa360/shared test` | 76 tests, 76 pass, 0 fail |
| `packages/shared` native funnel modules alone | 25 tests, 25 pass |
| `apps/api` native funnel files alone | 19 tests, 19 pass |
| `apps/admin-coc` native funnel files alone | 42 tests, 42 pass |
| Full `apps/api` suite (703 of 704 files) | 4340 tests, 4318 pass, 20 fail, 2 skipped |
| Full `apps/admin-coc` suite | 1938 tests, 1934 pass, 4 fail |
| `pnpm build:api` | exit 0 |
| `pnpm build:admin-coc` | exit 0; `/f/[slug]`, `/marketing/native-funnels` and `/marketing/native-funnels/[sourceFunnelId]` in the route manifest |
| `pnpm --filter @sa360/admin-coc lint` | exit 0 |

**Every failure above is pre-existing on `master`.** The same API test files run on `master` with no
native funnel code produce the identical 15 named failures (59 tests / 15 fail, plus 16 tests /
5 fail for the second group), and the full `admin-coc` suite on `master` produces the identical four
(1894 tests, 1890 pass, 4 fail). The branch adds 44 passing `admin-coc` tests and no failures.

### The one excluded API test file

`apps/api/src/services/ppl-fulfillment/buyer-inventory-availability.integration.test.ts` declares
`BULK_ROWS = 112_000` and its bulk `INSERT ... SELECT generate_series` pins Postgres at 100% CPU
without terminating in this environment. Run alone on `master` under a 1500-second timeout it exits
124 with zero tests reported, so the wedge is pre-existing and unrelated: this branch adds no column
to `LeadInventoryItem` or `SourceLeadEvent` and writes neither table. It was therefore excluded from
the full-suite run so that run could produce a complete result.

### CI

Both GitHub workflows (`api-production-build.yml`, `admin-coc-production-build.yml`) trigger only on
`pull_request`/`push` to `master`. This PR targets `feat/w49-funnel-management`, so GitHub reports no
checks. Both jobs' commands were run locally instead and both pass. `tsc` needs
`NODE_OPTIONS=--max-old-space-size=8192` on this VM; the default 2 GB heap aborts with an OOM
unrelated to any type error.
