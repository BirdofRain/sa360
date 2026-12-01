# Native funnel drafts (`native_funnel_v1`)

Date: 30 November 2026
Status: **DEFERRED.** Potential future SA360 consumer-facing funnel infrastructure. Not required for
the current LAL B2B website marketing objectives. Both flags are off, so nothing in this change
reads, writes, or renders in a deployed environment until somebody turns them on. See
`NATIVE_FUNNEL_V1_DEFERRAL.md` for the deferral rationale, the reusable parts, what overlaps the
separate LAL marketing website, and the consumer lead capture roadmap.
Contracts: `packages/shared/src/native-funnel.ts`, `packages/shared/src/native-funnel-attribution.ts`
Lane: B04, continuation of B03 (`funnel_management_v1`, draft PR #392)

## Why this exists

`funnel_management_v1` plans a duplicate and never writes. The duplication planner therefore
cannot answer the question Matt actually has — "let me change this page and keep the old version"
— because there is nowhere to put the change. ADR-2026-11-30 named exactly one thing that would
reopen its decision from the SA360 side: *"Approval to add a `SourceFunnel`-keyed content revision
table."* This change is that table, and the editing surface over it.

Option C in that ADR reserved the provider value `sa360_hosted` for funnels SA360 hosts itself.
This change makes that value real. Existing LeadCapture-hosted funnels and their intake are
untouched; no LeadCapture create, clone, publish, domain, or experiment call is implemented, and
none is added here.

## Schema review

### `SourceLeadProvider` gains `sa360_hosted`

A native funnel has no external provider, so it has neither a `providerFunnelId` nor a
`parentUrlKey`. The pre-existing identity constraint demanded one of them:

```sql
CHECK (
  ("providerFunnelId" IS NOT NULL AND btrim("providerFunnelId") <> '')
  OR ("parentUrlKey" IS NOT NULL AND btrim("parentUrlKey") <> '')
)
```

Three options were considered and rejected:

1. **Mint a synthetic `providerFunnelId`.** It would look like a provider id to every existing
   query and report, and `(provider, providerFunnelId)` uniqueness would start policing a value no
   provider issued.
2. **Put the public host in `parentUrlKey`.** The marketing host for `/f/{slug}` is still an open
   decision (see Dependencies), and `parentUrlKey` is an intake-matching key, not a routing target.
3. **Add a second slug column to `SourceFunnel`.** That makes two sources of truth for a funnel's
   public address.

What the migration does instead is widen the constraint by one disjunct, so SA360 itself is
accepted as the identity provider:

```sql
CHECK (
  "provider" = 'sa360_hosted'::"SourceLeadProvider"
  OR ("providerFunnelId" IS NOT NULL AND btrim("providerFunnelId") <> '')
  OR ("parentUrlKey" IS NOT NULL AND btrim("parentUrlKey") <> '')
)
```

Every existing row still satisfies the original two disjuncts, so no existing funnel changes
meaning and no backfill is needed.

`ALTER TYPE ... ADD VALUE` cannot be used in the transaction that adds it, so the migration file
runs two transactions of its own. Prisma sends migration files unwrapped, which is what makes that
legal here.

### Three new tables

| Table | Purpose | Notes |
| --- | --- | --- |
| `NativeFunnel` | One row per native funnel | `sourceFunnelId` unique, `slug` unique, `revision` is the optimistic-concurrency token, `draftContent` is the live draft |
| `NativeFunnelRevision` | Append-only content history | `(nativeFunnelId, revisionNumber)` unique; a publish points at one row and that row is never rewritten |
| `NativeFunnelAudit` | Append-only action history | `sourceFunnelId` is deliberately **not** a foreign key, matching `SourceFunnelLeadTypeAudit`, so a later registry delete cannot rewrite history |

Database-level CHECK constraints carry the invariants that must hold even if application code is
wrong:

- `NativeFunnel_leadDelivery_chk CHECK ("leadDeliveryEnabled" = false)` — the column exists so the
  contract can state the fact, and the database refuses to let anything set it. Turning delivery
  on is a future migration plus a reviewed decision, not a mistake someone can make.
- `NativeFunnel_slug_chk` — `^[a-z0-9][a-z0-9-]{1,62}$`, so a route cannot be stored that the
  shared normalizer would reject.
- `NativeFunnel_publish_state_chk` / `NativeFunnel_archive_state_chk` — a funnel cannot claim to be
  published without a published revision, or archived without an archive timestamp.
- `NativeFunnelAudit_action_chk` — the action vocabulary is closed.

### What is deliberately not in this schema

- **No scheduling column.** Scheduling URL and CTA destination stay on
  `SourceFunnelOperatorSettings` (`lal_funnel_operator_settings_v1`, B01). `NativeFunnel.sourceFunnelId`
  is the same key B01 is keyed by, so the association is structural and a duplicate gets its own
  scheduling row by construction.
- **No Aged Vet Leads copy.** That stays on `landing_content_v1` (B02). Nothing here reads or
  writes B02's `AdminRuntimeSetting` document, and a route test asserts that.
- **No analytics, submissions, delivery receipts, routing bindings, or credentials.** A duplicate
  copies the template reference and the plain-text content, and nothing else.

## Flags

Two separate exact-`"true"` flags, because staff editing must never imply a public page:

| Flag | What it opens | Default |
| --- | --- | --- |
| `SA360_NATIVE_FUNNEL_DRAFTS_ENABLED` | Admin API: list, read, create, duplicate, rename, save draft, publish, restore, archive | off |
| `SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED` | `GET /public/v1/native-funnels/:slug` and the Next.js `/f/{slug}` route | off |

With the drafts flag off, every admin route 404s *after* authentication, so route knowledge alone
reveals nothing. With the public flag off, the public API 404s, the Next.js loader makes no request
at all, and `/f/...` is not on the public-hostname allowlist — it keeps falling through to the
password gate like any other unknown path. A test asserts that the drafts flag alone does not open
the public read.

## Authorization

The existing Admin C.O.C. admin gate is retained, exactly as B03 recommended: `admin_coc` staff
access or the shared admin password. Observers are not allowlisted for these routes, a staff
workspace session is not granted the admin API path, and a request carrying a portal key, a portal
assertion, or a workspace key is refused with 403 before the admin key is even checked.

The scoped `marketing_operator` permission is **not** created here. It is B05's contract and needs
its own review.

## Public rendering

`/f/{slug}` renders the immutable published revision and nothing else. A draft, an archived
funnel, an unknown slug, a dark flag, and an unreachable API all produce the same 404. The page is
`noindex` for now because the marketing host is undecided.

The rendered body is one component shared by the public route and the operator's desktop and
mobile preview frames, so a preview cannot drift from a published page. It contains no form, no
input, and no link: a native funnel collects nothing today, and a test asserts the rendered markup
has zero `form`, `input`, `textarea`, `select`, `button`, and `a` elements.

`/get-started` is untouched. Its gating is unchanged for both flag states, and that is tested.

## Attribution

`native-funnel-attribution.ts` is design only — nothing calls it from a request path, because
nothing submits. It fixes the `SourceLeadEvent` shape a future native intake adapter must produce:
`sourceProvider = sa360_hosted`, `sourceType = lead_form`, and a funnel-scoped
`sa360_funnel:{slug}` key used for both `sourceRouteKey` and `sourceCampaignId`. A conversion keys
off `SourceFunnel.id`, so renaming a funnel or retiring a route cannot re-point history.

Intake is blocked on items listed in `NATIVE_FUNNEL_INTAKE_BLOCKERS`, including a
`SourceLeadSystem` value (`sa360_native_funnel`) that this change does **not** add — that enum
belongs to the Auth/Account lane. The core routing engine is not modified.

## Dependencies and merge sequence

This branch is based on `feat/w49-funnel-management` (B03, PR #392), not on `master`, because it
reuses B03's `normalizeManagedPublicRoute` and B03's explicit test-database guard.

Merge order:

1. **B03 #392** — `funnel_management_v1` and the test-database guard. Required.
2. **B04 (this change)** — `native_funnel_v1`.
3. **B01 #387** — `lal_funnel_operator_settings_v1`. Independent of this change, but the editor's
   scheduling card reports `storeAvailable: false` until it lands. Expect a small conflict in
   `apps/api/src/app.ts`: both changes register a `/public/v1` route block in the same place.

Cross-lane items this change touched or must not touch:

- `apps/api/src/services/client-onboarding-v2/google-only-quarantine.ts` — one line, adding
  `sa360_hosted` to `PRODUCTION_INTAKE_PROVIDERS`. That list documents itself as "every
  `SourceLeadProvider` value the current schema can store"; leaving it stale would let
  `operatorOwnedIntake` misclassify production intake as operator-owned test data. A new test
  asserts the list and the enum stay in step.
- **B05** owns `marketing_operator`. Not created here.
- **B06** owns the public marketing host decision. `/f/{slug}` is a path, not a host; nothing here
  assumes `portal.lifeagentlaunch.com` is the marketing domain.
- **A01** owns attribution. The contract above is a proposal for that review.
- **Auth/Account lane** owns `prisma/schema.prisma` migrations under the parallel-work model. This
  migration exists because the task explicitly authorized it; it still needs that lane's review.

## Activation requirements

Before `SA360_NATIVE_FUNNEL_DRAFTS_ENABLED` is set anywhere:

1. The migration must be applied to that environment.
2. The Auth/Account lane must have reviewed the widened identity CHECK.

Before `SA360_NATIVE_FUNNEL_PUBLIC_RENDERING_ENABLED` is set anywhere:

3. B06 must have decided the host `/f/{slug}` is served on.
4. Somebody must confirm the `noindex` default is right for that host, or change it deliberately.

Before a native funnel accepts a submission (not in this change at all):

5. Everything in `NATIVE_FUNNEL_INTAKE_BLOCKERS`.

## Rollback

- **Flags only.** Unsetting either flag closes the surface it opened with no data change. This is
  the first and usually the only step needed.
- **Code.** Reverting the three commits removes the routes, the UI, and the contracts. The tables
  remain and are inert: nothing else in the schema references `NativeFunnel`, and
  `SourceFunnel.nativeFunnel` becomes an unused optional relation.
- **Schema.** Dropping the three tables is safe once no native funnel row exists. The widened
  identity CHECK can be narrowed back only after any `provider = 'sa360_hosted'` `SourceFunnel` rows
  are removed. The enum value itself cannot be dropped by a Postgres `ALTER TYPE`, so it would stay
  as an unused value — which is why it is additive and harmless to leave in place.
