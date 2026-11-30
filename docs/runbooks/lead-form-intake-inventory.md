# Lead form intake inventory and retry-replay runbook

Audit date: 2026-11-30. Scope: inbound lead form integration and normalization
(the Ingestion lane). Aged eligibility, outbound delivery mapping, and delivery
verdicts are owned elsewhere and are only referenced here.

Everything below was read from this repository. No external LeadCapture, Meta,
GHL, or Zapier configuration was inspected or changed, so every statement about
a provider-side setting is marked as unverified and needs operator confirmation
before launch.

## 1. Inbound entry point inventory

All of these are registered in `apps/api/src/app.ts`; none is dormant.

| Route | Lane | Auth header | Secret | Identity source |
| --- | --- | --- | --- | --- |
| `POST /webhooks/leadcaptureio`, `/webhooks/leadcaptureio/:routeKey` | LeadCapture legacy | `x-sa360-leadcapture-key` or Basic | `SA360_LEADCAPTURE_WEBHOOK_SECRET` | `lead_id` or `ref_id`, else synthesized |
| `POST /sources/leadcapture/nextgen/lead-created` | LeadCapture NextGen | `x-sa360-leadcapture-nextgen-key` or Basic | `SA360_LEADCAPTURE_NEXTGEN_WEBHOOK_SECRET` | `lead_id`, UUID required |
| `POST /webhooks/meta/leadgen`, `POST /sources/facebook/lead-created` | Meta direct | `X-Hub-Signature-256` | `META_APP_SECRET` | Meta `leadgen_id` |
| `POST /sources/zapier/facebook-lead` | Zapier relay | `x-sa360-zapier-facebook-key` | `SA360_ZAPIER_FACEBOOK_WEBHOOK_SECRET` | Meta `leadgen_id` |
| `POST /sources/leadconduit/facebook-lead` | LeadConduit | `x-sa360-leadconduit-key` or Basic | `SA360_LEADCONDUIT_WEBHOOK_SECRET` | delivery/lead id |
| `POST /sources/google-sheet/lead-created` | Sheets connector | `x-sa360-secret` | `WEBHOOK_SECRET` | envelope `lead_uid` |
| `POST /webhooks/ghl/lifecycle-event` | GHL lifecycle | `x-sa360-secret` | `WEBHOOK_SECRET` | `contact.lead_uid` |
| `POST /voice/synthflow/*` | Synthflow voice | `x-sa360-secret` | `WEBHOOK_SECRET` | not a form intake path |

Notes that matter for launch:

- The Sheets connector and the GHL lifecycle webhook share `WEBHOOK_SECRET` with
  the Synthflow voice routes. Rotating it rotates all three at once.
- `POST /sources/facebook/test-lead` returns 403 in production and only accepts
  a fixture when `SA360_META_LEAD_ADS_FIXTURE_ENABLED=true`.
- Legacy LeadCapture still accepts form-encoded bodies, which is how native form
  posts arrive. The NextGen route is JSON-only and rejects a non-UUID `lead_id`.

### Legacy versus NextGen

`SA360_LEADCAPTURE_NEXTGEN_INTAKE_STAGE` gates the NextGen lane through
`capture_only` → `inventory_only` → `normalize_route_proof` →
`shadow_fulfillment` → `live_canary`, defaulting to `capture_only`. A campaign
listed in the legacy pause set makes the legacy route answer 409 and directs the
caller to the NextGen route, so a campaign is never live on both lanes at once.

### Zapier and native GHL dependence

- `POST /sources/zapier/facebook-lead` is the only route that requires Zapier.
  It shares Meta's `leadgen_id` identity, and `facebook-capture-provenance.ts`
  separates Zapier from direct intake on that identity, so running both lanes
  for one page does not double-count.
- `POST /webhooks/ghl/lifecycle-event` is the native GHL dependence. It records
  `LifecycleEvent` rows and is not a lead form intake path.
- LeadCapture forms, on both lanes, need neither Zapier nor GHL to enter SA360.

## 2. Timestamps

Two timestamps are deliberately distinct and must stay that way:

- **Original generation** — `routing.source_intake.submitted_at` and
  `generated_at` inside `SourceLeadEvent.normalizedPayloadJson`, taken from the
  provider's `submitted_at`. Legacy can synthesize it from a date-only `date`
  field, so it is sometimes only day-precise.
- **First SA360 intake** — `SourceLeadEvent.receivedAt`.

`selectCampaignAgeReference` prefers `submitted_at` and falls back to
`received_at`, reporting which it used. `LeadInventoryItem.generatedAt` resolves
from provider timestamps and never silently falls back to `receivedAt`.

A retry must not advance `receivedAt`; that is covered by
`leadcapture-legacy-replay.integration.test.ts`.

## 3. Field mapping and visibility of unknown fields

Unmapped incoming keys are not dropped. `source-attribute-extractor.service.ts`
preserves each one in `unmappedSourceFieldsJson`, and
`source-enrichment.service.ts` raises the enrichment status to
`mapping_required` when nothing mapped, or adds a delivery warning when some
did. Disagreeing aliases are recorded in `fieldAliasConflicts`, and
`source-schema-drift.service.ts` reports newly seen keys per route.

`DATE` → `date_of_birth` correction is **scoped, not global**. Bare `date` is in
`AMBIGUOUS_INCOMING_FIELD_KEYS`, so it never becomes a birthday through the
global alias table. Only a funnel with an explicit entry in
`SCOPED_INCOMING_FIELD_BINDINGS` maps `date` to `date_of_birth`. The legacy James
Torrey route deliberately keeps `date` plus `time` as the submission calendar.
Adding a funnel to that registry is the only correct way to enable the
correction for a new form.

### Known gap, not changed here

Contact-level `state` is passed through as trimmed text by
`leadcapture-io-normalizer.ts`, so a form posting `"Florida "` stores that
string rather than `FL`. Inventory normalizes separately through
`normalizeInventoryState`, so facets stay correct, but a delivery payload built
from `contact.state` receives the unnormalized value. Normalizing at the contact
level would change outbound payloads, which the delivery lane owns, so it is
recorded here as a cross-lane dependency rather than fixed in this change.

## 4. Retry idempotency

Before this change the legacy lane inserted one `SourceLeadEvent` per request:

- With a provider `lead_id` or `ref_id`, the retry was caught after the fact by
  `evaluateSourceLeadEventCorrelation` and held at `duplicate_blocked`. Delivery
  was not duplicated, but a second lead row and a second routing decision were.
- With a synthesized `gen-<hash>` identity, correlation returns early for a
  generated id, so the retry stayed `routing_matched` — the exact status
  `recordExternalWebhookAttempt`, `recordGhlAssociationDispatchOutbox`, and
  `recordCompanySheetsCampaignIntent` act on — and scheduled delivery again.

Every committed legacy webhook fixture carries `lead_id` or `ref_id`, so the
second case is reachable by configuration rather than evidenced by a fixture. It
is covered by a synthetic payload in the integration test.

Intake now claims its event by canonical identity under the same advisory lock
the Meta lane uses, and returns the first event untouched when the identity is a
retry:

| Identity | Behavior |
| --- | --- |
| Provider `lead_id` / `ref_id` | Replays for as long as the row exists |
| Synthesized `gen-<hash>` | Replays only within the retry window |
| Synthesized, window elapsed | Records a distinct lead, as before |
| Existing row never normalized | Finishes in place, keeping its first receipt |

A replay re-runs nothing: no normalization, routing, enrichment, inventory, or
delivery scheduling. It answers 200 with `duplicate: true` and a
`replayReason`, and the webhook request log stores `idempotent_replay` so a
retry is never counted as a fresh match.

The window exists because the synthesized id is a content hash over route key,
phone, email, and `submitted_at`. When legacy supplies only a date, two genuine
submissions by one consumer on one funnel on one day hash identically, so an
unbounded match would discard a real lead.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD` | off | Set `true`, `on`, `1`, or `yes` to enable the guard. Any other value leaves it off |
| `SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS` | `900` | Window for synthesized identities; an unusable value logs and keeps the default |

The guard is off until it is set, so merging changes no intake behavior in any
environment. Enable it one environment at a time, starting with isolated
staging. Only the four opt-in values turn it on, so a typo leaves intake on its
current behavior instead of silently enabling a new one. Both variables are read
per request, so a change takes effect once the environment is updated and the
process restarts.

Enable it per route only where the forms send `lead_id` or `ref_id`. On a route
whose forms send neither, identity is a content hash, and two genuine
submissions sharing route key, phone, email, and submitted_at are not
distinguishable from a retry inside the window; the second is discarded. That
case is asserted in
`leadcapture-legacy-replay-delivery-intent.integration.test.ts`.

## 5. Unmatched and ambiguous routing

A lead that matches no rule is stored `routing_unmatched` with no fallback
tenant, and is reviewed in Admin C.O.C. A lead with no deliverable identity
becomes `needs_review`. The NextGen lane additionally refuses
`keyword_fallback` and `utm_campaign` matches for canary eligibility, demoting
them to `routing_unmatched` so a loose match never implies a client
association. A replay reports the stored verdict rather than re-deciding it, so
a retry cannot move a lead out of review.

## 6. Remaining manual setup

These are operator actions. None was performed in this change, and each needs
confirmation against the live provider console before launch.

1. **Confirm the legacy webhook secret and auth mode per form.** Each legacy
   form must send `x-sa360-leadcapture-key` or Basic credentials matching
   `SA360_LEADCAPTURE_WEBHOOK_SECRET`. A form that was configured before the
   secret was set answers 503 `integration_not_configured`, which is visible in
   the webhook request log.
2. **Confirm `sa360_route_key` per form.** Either the form posts it or the form
   posts to `/webhooks/leadcaptureio/:routeKey`. A missing key resolves to
   `UNKNOWN_ROUTE` and the lead lands unmatched.
3. **Register each form's page identity** so a confirmed source association
   exists, otherwise routing falls back to rule matching only.
4. **Decide `date` handling per form.** If a form's `date` field is a birthday,
   add that funnel to `SCOPED_INCOMING_FIELD_BINDINGS`. Until then the value
   stays an ordinary attribute and is preserved, not reinterpreted.
5. **Confirm whether each form supplies a stable `lead_id` or `ref_id`.** A form
   that supplies neither relies on the bounded window for retry protection.
   Prefer enabling a provider id. Record the answer per form before launch; this
   is the single highest-value setup item for retry safety.
6. **Confirm the retry policy of each provider** so the window covers it. Any
   provider whose backoff can exceed 15 minutes needs a larger
   `SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS`.
7. **Leave delivery flags alone** until the canary below is signed off.

## 7. Controlled end-to-end canary plan

No live lead may be sent while running this. Steps 1 to 3 touch no external
system. Steps 4 and 5 need separate written approval because they involve a real
form submission.

1. **Local proof.** Run `leadcapture-legacy-replay-guard.test.ts`,
   `leadcapture-legacy-replay.integration.test.ts`, and
   `leadcapture-legacy-replay-delivery-intent.integration.test.ts` against the
   local `sa360_test` database. The third one counts delivery intents per
   configured destination and traps `fetch`, so it also proves nothing left the
   process. This is what has been done so far and proves nothing about
   production.
2. **Staging replay, no provider involved.** Set
   `SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD=true` in staging only — it is off
   until set — and with delivery flags off post a synthetic payload twice to the
   staging legacy route. Expect one `SourceLeadEvent`, one
   `RoutingDryRunDecision`, `duplicate: true` on the second response, and one
   `idempotent_replay` row in the webhook request log. Then post the same
   payload several times concurrently and confirm it still resolves to one
   event; expect one routing decision per concurrent attempt, which is the
   known redundant-work cost rather than a second lead.
3. **Staging synthesized identity.** Repeat step 2 with `lead_id` and `ref_id`
   omitted. Expect the same single-row outcome and
   `replayReason: generated_fingerprint_within_window`. Then set
   `SA360_LEADCAPTURE_LEGACY_REPLAY_WINDOW_SECONDS=0`, repeat, and confirm two
   leads, which proves a genuine resubmission is still accepted.
4. **One real form submission, delivery still off.** Requires approval. Submit
   one lead from one low-volume form, then ask the provider to resend the same
   delivery. Confirm one lead, one routing decision, an unchanged `receivedAt`,
   and a `submitted_at` that still differs from it.
5. **Delivery-on canary for that one form.** Requires separate approval and the
   delivery lane's sign-off, since delivery verdicts are not owned here. Confirm
   exactly one outbound schedule for the resent delivery.

Rollback at any step: clear `SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD` (or set it
to anything other than the opt-in values) and restart. Intake returns to
inserting one event per request, where a provider id is still held at
`duplicate_blocked`.

## 8. Where retries are visible, and what stops appearing

Enabling the guard moves a retry out of the lead table and into the request log,
so two operator numbers change together. Both are served by
`GET /admin/v1/delivery-diagnostics/summary`.

| Surface | Reads | Effect once enabled |
| --- | --- | --- |
| `intake.data.totals.duplicates` | `SourceLeadEvent.status = duplicate_blocked` | Falls toward zero for this lane; a collapsed retry never creates the row it counted |
| `intake.data.webhookRequests.bySource[].byProcessingStatus` | `WebhookRequestLog.processingStatus` | Gains `idempotent_replay`, which is where the same retries become visible |

No alert threshold reads the duplicate count: `buildAttention` only escalates
`intake_delivery_failed`. The remaining readers of `duplicate_blocked` are
per-row and degrade to "no such rows" rather than breaking — the Source Intake
status badge colour, `live-lead-pool`'s `duplicateBlocked` flag, and
`lead-delivery-status`, which maps the status to `review_required` and
`skipped`. The `duplicate_blocked` reason codes in `fulfillment-shadow` and the
admin GHL delivery action are buyer-side and delivery-attempt reasons, not this
status, and are unaffected.

A retry is also visible in the webhook response (`duplicate: true` plus
`replayReason`) and in the `source_intake.leadcapture.idempotent_replay` log
line, which carries the event id, route key, and reason.

One nuance to expect during the canary: only a retry arriving *after* the first
attempt finished is labelled a replay. Retries that race the first attempt
resume the same event and are reported as ordinary intakes, so they appear as
normal `routing_matched` traffic rather than as `idempotent_replay`.

Two notes are owed to other lanes rather than changed here. The documented
command-center gap list in `activity-snapshot.ts` states that NextGen replay,
LeadConduit terminal replay, and Meta canonical claim return the existing event
without a second `receivedAt`, and that the list has no retry flag; legacy
LeadCapture becomes the fourth such lane. Operators who want a retry queue need
that flag, which is Admin C.O.C. work.
