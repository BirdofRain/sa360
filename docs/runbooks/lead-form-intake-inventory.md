# Lead form intake inventory and retry-replay runbook

Audit date: 2026-11-30. Scope: inbound lead form integration and normalization
(the Ingestion lane). Aged eligibility, outbound delivery mapping, and delivery
verdicts are owned elsewhere and are only referenced here.

Sections 1 to 8 were read from this repository. Section 9 adds a read-only
inspection of the live LeadCapture.io account, performed through its read APIs
on 2026-11-30. Nothing external was changed: no integration was created,
edited, activated, or deactivated, and no lead was submitted. Credentials and
consumer PII are deliberately absent; funnel and integration identifiers are
included because they are needed to act on the checklist.

Production SA360 state — which environment variables are set, and which leads
have actually arrived — was not read and is marked UNKNOWN where it matters.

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
| Synthesized `gen-<hash>` | Never collapsed; records a distinct lead, as before |
| Existing row never normalized | Finishes in place, keeping its first receipt |

A replay re-runs nothing: no normalization, routing, enrichment, inventory, or
delivery scheduling. It answers 200 with `duplicate: true` and a
`replayReason`, and the webhook request log stores `idempotent_replay` so a
retry is never counted as a fresh match.

Only a provider-issued id is collapsed. The provider resends the original
payload on retry and on a manual resend, and its own documentation asks the
receiver to deduplicate on `lead_id`, so that match is exact.

A synthesized id is never collapsed. It hashes route key, phone, email, and
`submitted_at`, and legacy `submitted_at` can be day-precision, so two genuine
submissions by one consumer on one funnel on one day hash identically. No time
window separates those cases: the provider retries across roughly two and a
half hours (immediate, 1m, 5m, 30m, 2h) and a manual resend has no deadline, so
any window wide enough to cover a retry is also wide enough to swallow a real
second submission. A route whose forms send no provider id therefore keeps its
pre-guard behavior, and the fix for it is to configure the id at the provider.
Both halves are asserted in
`leadcapture-legacy-replay-delivery-intent.integration.test.ts`.

### Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `SA360_LEADCAPTURE_LEGACY_REPLAY_GUARD` | off | Set `true`, `on`, `1`, or `yes` to enable the guard. Any other value leaves it off |

The guard is off until it is set, so merging changes no intake behavior in any
environment. Only the four opt-in values turn it on, so a typo leaves intake on
its current behavior instead of silently enabling a new one. The variable is
read per request, so a change takes effect once the environment is updated and
the process restarts.

The flag is process-wide on the single `sa360-api` component, so there is no
per-route scope today: setting it covers every legacy route in that
environment. That is safe for the collapse rule above, which only acts on a
provider id. If a future rollout needs one route at a time, the smallest change
is a CSV route-key allowlist alongside the existing
`SA360_LEADCAPTURE_NEXTGEN_LEGACY_PAUSE_CAMPAIGN_IDS` check in
`processLeadCaptureIoWebhookIntake`.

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
5. **Confirm each form supplies a stable `lead_id` or `ref_id`.** This is the
   only retry protection available, so a form that supplies neither has none.
   LeadCapture.io sends `lead_id` on every payload by default; confirm it is
   mapped into SA360's integration rather than assumed. Record the answer per
   form before launch; this is the single highest-value setup item for retry
   safety.
6. **Leave delivery flags alone** until the canary below is signed off.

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
   omitted. Expect two leads, not one: a synthesized identity is never
   collapsed, which is what keeps a genuine same-day resubmission from being
   discarded. Confirm `duplicate` is absent from the second response.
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

Enabling the guard moves a provider-id retry out of the lead table and into the
request log, so two operator numbers change together. Both are served by
`GET /admin/v1/delivery-diagnostics/summary`. A form with no provider id changes
neither number, because nothing about its handling changes.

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

## 9. Active form readiness (read-only provider inspection, 2026-11-30)

The provider account holds seven funnels with status `active`; one is an
internal template with no lead traffic and is excluded. A funnel marked `draft`
in the provider console is not necessarily idle, but only `active` funnels are
in scope here.

**The headline finding: no active form posts to the legacy intake route.** Every
SA360 integration found on an active funnel targets
`POST /sources/leadcapture/nextgen/lead-created` with the NextGen key header.
The legacy lane, and therefore the replay guard in section 4, currently protects
no live traffic.

**The second finding: three of the six active forms do not reach SA360 at all.**
That is the gap to close for intake readiness, and it is independent of replay
handling.

### 9.1 Readiness matrix

| Form (funnel id) | Leads to date | Lane | SA360 integration | Submission id | Id stable on retry | Mapping gaps | Confirmed source association | Routing readiness | Other destinations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| James Torrey, Age + OTP (`97c24cee`) | 702 | NextGen | present, active | `lead_id` | yes | `campaign` not `campaign_id`; `age` with no `date_of_birth`; unlabeled `buttons` | no | UNKNOWN, needs rule check | GHL (LeadConnector) |
| Tori Haskell (`96b80928`) | 1593 | NextGen | present, active | `lead_id` | yes | unlabeled `buttons` | yes, in `source-field-alias.registry.ts` | UNKNOWN, needs rule check | GHL (LeadConnector) |
| Self Employed Health, Zach Busch (`168f00d0`) | 2206 | NextGen | present, active | `lead_id` | yes | `zippostal` is not a recognized zip alias; `annual_income`, `current_premium`, `keep_current_doctor`, `coverage_options_for` unmapped; unlabeled `buttons`, `buttons_copy` | no | UNKNOWN, needs rule check | Make.com webhook |
| Austin Wolfe (`7f8863aa`) | 680 | none | **absent** | n/a until configured | n/a | not assessable until configured | no | blocked | GHL (LeadConnector) |
| NEW VET TEMPLATE, Rob Arden (`ccce1a2a`) | 78 | NextGen | present, **inactive** | `lead_id` | yes | `age_band`, `coverage_topic`, `lead_source`, `utm_*` unmapped; `age` with no `date_of_birth` | no, and the registry's `ROB_ARDEN` entry names a different funnel | blocked | GHL (LeadConnector), plus an inactive LeadConnector integration |
| NEW VET TEMPLATE, Madison Pimentel (`f50a91d3`) | 74 | NextGen | present, **inactive** | `lead_id` | yes | same as Rob Arden | no | blocked | GHL (LeadConnector), plus an inactive LeadConnector integration |

Mapping gaps were measured by running each form's actual webhook key set
through `resolveIncomingPayloadFields`, not by reading the alias table. Every
form resolved `first_name`, `last_name`, `email`, `phone`, and `state`, and no
form produced an alias conflict. `state_of_residence` on the NEW VET template is
a recognized alias and is fine. `campaign_id`, `adset_id`, `ad_id`, and the
`utm_*` keys are transport and attribution keys rather than consumer
attributes, so their absence from the attribute set is expected; `campaign` on
the James Torrey form is not a recognized spelling of any of them.

Unmapped keys are not silently dropped: they are preserved in
`unmappedSourceFieldsJson` and raise the enrichment status to
`mapping_required` or add a delivery warning, per section 3. They are listed
here because an unlabeled question reaches a buyer as an unlabeled question.

### 9.2 Submission identifier

Every SA360 integration on every active funnel declares
`systemFieldNames.leadId = "lead_id"`. The provider documents `lead_id` as a
UUID present on every webhook payload, states that an automatic retry and a
manual resend send the same payload, and explicitly recommends deduplicating on
`lead_id`. That is a provider-issued identifier for every applicable form, so no
heuristic is needed anywhere.

Two provider features would weaken that and are **off on all three
SA360-connected funnels**, confirmed by reading their settings:

- **Partial lead capture.** When on, an abandoned form is delivered first and
  the completed submission is delivered later under the same `lead_id`. SA360
  handles that correctly today — `mergeLeadCaptureReplayNormalizationInput`
  keeps the original identity and authoritative `submitted_at` while letting the
  later payload add questionnaire and proof data — but it must be turned on
  deliberately, not discovered.
- **Duplicate Lead Check.** Its `skip_delivery` action would drop a submission
  at the provider before SA360 ever sees it, on an email or phone match within
  30 days. That is the same lead-loss shape R01 rejected, decided one layer
  earlier and invisible to SA360. Leave it off, or leave it on `flag`.

### 9.3 Missing configuration checklist

Operator actions. None was performed. Items 1 to 3 are what stop leads from
reaching SA360 today.

1. **Austin Wolfe (`7f8863aa`) has no SA360 integration.** 680 leads have been
   collected and none can have reached SA360 from this funnel. Create the
   integration (9.4).
2. **Rob Arden (`ccce1a2a`) SA360 integration is inactive.** Configured but
   switched off. Activate it (9.4, step 6).
3. **Madison Pimentel (`f50a91d3`) SA360 integration is inactive.** Same.
4. **Confirm `SA360_LEADCAPTURE_NEXTGEN_WEBHOOK_SECRET` is set** on the
   `sa360-api` component and matches the key configured in each integration's
   header. A mismatch answers 401; an unset secret answers 503
   `integration_not_configured`. Both are visible in the webhook request log.
5. **Confirm `SA360_LEADCAPTURE_NEXTGEN_INTAKE_STAGE`.** Documented as
   `inventory_only` in production, which captures and inventories but does not
   deliver. Leads arriving at that stage are not lost, but they are not
   delivered either, so this is the flag to check before anyone concludes
   intake is broken. UNKNOWN as read from this repository.
6. **Add a `campaignRoutingRule` for each funnel that has no confirmed source
   association.** Only Tori Haskell is in the confirmed registry. Without
   either, a lead lands `routing_unmatched` and waits in review.
7. **Fix the `ROB_ARDEN` registry entry.** `source-field-alias.registry.ts`
   binds `ROB_ARDEN` to funnel `c5e832d0-ef1b-4837-960c-d312f7ebbd2b`, which is
   not the active Rob Arden funnel `ccce1a2a`. Whichever is correct, the active
   funnel currently has no confirmed association. Repository change, not a
   provider change.
8. **Rename `zippostal` to `zip` on the Zach Busch form,** or add it to the zip
   alias list. It is not recognized today.
9. **Rename `campaign` to `campaign_id` on the James Torrey form.**
10. **Decide `age` versus `date_of_birth`** on James Torrey and both NEW VET
    forms. They send a number with no birthday, so anything downstream that
    needs a date has none. Aged eligibility is the A02 lane; this is the intake
    half of that dependency.
11. **Label the `buttons` and `buttons_copy` questions** so the answer carries
    its question.
12. **Note on the James Torrey funnel:** phone OTP was disabled on 2026-10-14
    despite the funnel being named "Age + OTP", and email verification is off.
    Flagged as a lead-quality observation, not an intake blocker.

### 9.4 Exact manual setup instructions

For Austin Wolfe, and as the reference for the two inactive integrations.
Perform these in the LeadCapture.io console, with SA360 delivery flags
unchanged.

1. Open funnel **Austin Wolfe** (`7f8863aa`) → Integrations → Add integration →
   Webhook.
2. **URL:** `https://<sa360-api-host>/sources/leadcapture/nextgen/lead-created`.
   The app host is in `docs/demo/leadcaptureio-webhook-setup.md`; use the same
   host the three working integrations already point at.
3. **Method** POST, **format** JSON. The NextGen route is JSON-only.
4. **Header:** `x-sa360-leadcapture-nextgen-key` set to the value of
   `SA360_LEADCAPTURE_NEXTGEN_WEBHOOK_SECRET`. Copy it from the secret store,
   not from another integration's console view.
5. **Field mapping.** Mirror an existing working integration, and make sure of
   three things: `lead_id` is included as the system lead id; `parent_url` is
   included, because source association keys on its hostname and path; and the
   contact keys are spelled `first_name`, `last_name`, `email`, `phone`,
   `state`.
6. **Save, then activate.** For Rob Arden and Madison Pimentel, only this step
   is needed: open the existing SA360 integration and set it active.
7. **Do not enable Duplicate Lead Check with `skip_delivery`,** and do not
   enable partial lead capture as part of this change. See 9.2.
8. **Then register the funnel's page identity** for source association, or add a
   routing rule, per checklist item 6. Until one exists the lead arrives and
   waits in review rather than being lost.

### 9.5 Controlled intake canary for a newly connected form

This is the intake equivalent of section 7 and carries the same rule: no live
lead may be submitted without separate written approval.

1. **Before activating,** record the current lead count for the funnel and the
   current `webhookRequests.bySource` counts from
   `GET /admin/v1/delivery-diagnostics/summary`, so the canary has a baseline.
2. **Activate the integration for one form only** — Rob Arden (78 leads) is the
   lowest-volume candidate and already has its integration configured, so it is
   the smallest change that proves the path.
3. **Submit one test lead through the provider's own test facility,** which
   requires approval. Confirm in SA360: one `SourceLeadEvent`, a non-generated
   `sourceLeadId`, `submitted_at` distinct from `receivedAt`, and a routing
   verdict that is either `routing_matched` or a `routing_unmatched` row visible
   in review. An unmatched verdict is a pass for this step; it proves intake
   works and routing configuration is the remaining item.
4. **Ask the provider to resend that delivery.** Confirm one lead, one routing
   decision, an unchanged `receivedAt`, and `idempotent_replay` in the webhook
   request log. This exercises the NextGen lane's own idempotency, which is
   already live, not the legacy guard.
5. **Watch one day of real traffic with delivery still off,** then compare the
   funnel's provider-side lead count against SA360's intake count for that
   route. They should agree. A shortfall points at auth or mapping, both visible
   in the webhook request log.
6. **Only then hand off to the delivery lane** for a delivery-on canary, which
   is A04's decision and not covered here.

## 10. Phase 3: verified production configuration and canary readiness

Read-only provider inspection, 2026-12-01. Nothing external was changed and no
lead was submitted. This section supersedes section 9 where they disagree;
section 9's unknowns are resolved here and two of its statements were wrong.

### 10.1 What `normalize_route_proof` actually does

R01 reported the production stage as `normalize_route_proof`. That is confirmed
independently: the provider's own per-lead delivery log stores SA360's response
body, and it reads `"intakeStage": "normalize_route_proof"` on every
SA360-connected form. Section 9's `inventory_only` was taken from a document and
was out of date.

The stage's rank is 2 of 5. From `leadcapture-nextgen-stage.ts` and the gates in
`leadcapture-nextgen-intake.service.ts`, rank 2 **does** run normalization,
routing match, routing persistence, and canonical inventory, and **does not**
run the shadow fulfillment outbox (needs rank 3) or the live canary attempt
(needs rank 4).

**It is not a delivery guard.** A matched lead reaches
`persistRoutingAndDuplicate`, which records a Company Sheets campaign intent, a
GHL association outbox row, and an external webhook attempt whenever the lead
settles at `routing_matched`. Each recorder is gated only by its own flag, not
by the stage. The `nextAction` string the API returns —
"delivery remains shadow-gated" — refers to the shadow fulfillment outbox
alone, and reading it as "nothing can be delivered" would be wrong.

| Side effect | What actually gates it at rank 2 |
| --- | --- |
| Normalization, routing verdict, routing decision row | nothing — always runs |
| Canonical inventory item | nothing — always runs |
| Company Sheets campaign intent | `SA360_COMPANY_GOOGLE_SHEETS_DISPATCH_ENABLED` + per-client destination with a dispatch cutoff |
| GHL association outbox row | `SA360_GHL_ONGOING_DELIVERY_ENABLED` + source-association routing authority + resolved GHL location |
| External webhook attempt | `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` + per-client enabled destination |
| Shadow fulfillment outbox | stage rank ≥ `shadow_fulfillment` |
| Live canary delivery attempt | stage rank ≥ `live_canary`, plus its own gate |
| GHL contact creation / workflow enrolment | the worker's own `SA360_GHL_ONGOING_DELIVERY_ENABLED` check, downstream of an outbox row |
| Lead-received notice, success notification | a `GhlLiveDeliveryRun` existing, plus their own flags |

Every recorder additionally returns early unless `status === "routing_matched"`.

### 10.2 Proven isolation mechanism

The safe posture for a first canary needs no global flag change, which matters
because changing one would affect every form at once.

**An unmatched route cannot deliver.** Connect a form's intake while it has no
routing rule and no confirmed source association, and the lead settles at
`routing_unmatched`, which every recorder refuses. The lead is still captured,
normalized, and reviewable, so isolation does not cost the lead.

This is asserted, not assumed, in
`leadcapture-nextgen-canary-isolation.integration.test.ts`:

| Test | Asserts |
| --- | --- |
| unmatched route, **all three delivery flags on** | zero Company Sheets intents, zero GHL association rows, zero external webhook attempts, zero fulfillment outbox rows, no outbound call, and the lead normalized and readable |
| matched route, delivery flags unset | the same zeros — the independent second layer |
| matched route, GHL flag on | the recorder does run, so the stage is proven not to be the guard |

`fetch` is trapped for the whole file, so a pass also proves nothing left the
process.

### 10.3 Verified production configuration

| Item | Status | Evidence |
| --- | --- | --- |
| NextGen intake stage | `normalize_route_proof` | SA360 response body in the provider's delivery log for all three connected forms |
| NextGen webhook secret present | yes, value never read | each SA360 integration carries one header entry; the read API returns the name only, by design |
| Integration headers correct | yes, inferred | SA360 answers HTTP 200 with `ok: true`; a missing secret answers 503 and a wrong one 401 |
| James Torrey routing | **matched** | `status: routing_matched`, `matched: true` |
| Zach Busch routing | **matched** | `status: routing_matched`, `matched: true` |
| Tori Haskell routing | **unmatched** | `status: routing_unmatched`, "no fallback client assigned" |
| Delivery isolation available | yes | 10.2 |
| Which delivery flags are set in production | **UNKNOWN** | not readable from here; see 10.7 item 1 |

Section 9 claimed routing readiness was unknown for all three and that Tori was
the best-configured form because it is the only one in the in-repo registry. The
opposite is true: Tori is the one form whose leads are landing in review.

### 10.4 Complete destination inventory, and an audit caveat

`list_integrations` is **not** a complete destination list. For the Self
Employed Health funnel it returns two destinations while the per-lead delivery
log shows four. It omits Zapier integrations and the Meta Conversions API. The
authoritative source is the per-lead delivery log.

Every destination below returned HTTP 200 on the inspected lead.

| Form | Live destinations today | SA360 |
| --- | --- | --- |
| James Torrey | SA360, Vet Life GHL, Meta CAPI | matched |
| Tori Haskell | Tori GHL, Meta CAPI, SA360 | unmatched |
| Zach Busch | Make webhook, **Zapier**, Meta CAPI, SA360 | matched |
| Rob Arden (active) | Rob Arden New Vet GHL trigger, **Zapier**, Meta CAPI | none |
| Madison Pimentel | Madison New Vet GHL trigger, **Zapier**, Meta CAPI | none |
| Austin Wolfe | Austin GHL, **Zapier**, Meta CAPI | none |

Section 9 listed no Zapier dependency and attributed a Make.com destination to
the wrong funnel. Four funnels have a per-funnel Zapier integration, each with
its own id. **What those Zapier flows write to is not visible from the provider
API and must be confirmed in the Zapier account before SA360 delivery is enabled
for any of these forms**, because a Zapier flow that writes into GoHighLevel
would make an SA360 GHL delivery the third writer for one lead.

### 10.5 Rob Arden identity: historical and replacement, not a bad mapping

These are two funnels for one agent, and the registry entry is correct for the
funnel it names. Do not repoint it.

| | Registry entry | Active form |
| --- | --- | --- |
| Provider funnel id | `c5e832d0-ef1b-4837-960c-d312f7ebbd2b` | `ccce1a2a-91b0-4eb6-bc62-388453c46ec4` |
| Name | Life Insurance For Veterans - Rob Arden | NEW VET TEMPLATE - Rob Arden |
| Status | `draft` | `active` |
| Page | `go.lifeinsuranceforvets.com/learn-rob-arden` | `go.lifeinsuranceforvets.com/learn-rob-arden-v2` |
| Birthday field | a DOB step whose key is `date` | **no `date` field at all**; sends `age_band` and `age` |

The registry entry exists to bind `date` → `date_of_birth` for that one page.
Its comment, "the public form's DOB step webhooks `date`", matches the
historical funnel's actual field list. The replacement form never sends `date`,
so moving the binding to it would bind a key that cannot arrive.

The two pages have different `parentUrlKey` values, so there is **no collision**
on `SourceFunnel`'s `@@unique([provider, parentUrlKey])` and no ambiguity. The
active form simply needs its own association row, which it does not yet have.

### 10.6 Exact source associations required

`parentUrlKey` is hostname plus pathname with the query dropped. These values
were read from live `parent_url` fields, not guessed from a naming pattern — note
that James Torrey and Tori Haskell use numeric page slugs that no convention
would predict.

| Form | `provider` | `providerFunnelId` | `parentUrlKey` |
| --- | --- | --- | --- |
| James Torrey | `leadcapture_io` | `97c24cee-0530-41db-b4d6-20981ca32397` | `go.lifeinsuranceforvets.com/learn-731462` |
| Tori Haskell | `leadcapture_io` | `96b80928-a16d-491b-a8f7-f3528becf567` | `go.lifeinsuranceforvets.com/learn-5428` |
| Zach Busch | `leadcapture_io` | `168f00d0-99a5-44bb-9356-bf5129b69393` | `go.selfemployedhi.com/zach-busch` |
| Rob Arden (active) | `leadcapture_io` | `ccce1a2a-91b0-4eb6-bc62-388453c46ec4` | `go.lifeinsuranceforvets.com/learn-rob-arden-v2` |
| Madison Pimentel | `leadcapture_io` | `f50a91d3-c874-4612-b2f4-9f44e87784a7` | `go.lifeinsuranceforvets.com/learn-madison-pimentel-v2` |
| Austin Wolfe | `leadcapture_io` | `7f8863aa-7dbf-4008-b1f8-b2e2c4ac5ee0` | `go.lifeinsuranceforvets.com/learn-austin-wolfe` |

Each association also needs `associationStatus` confirmed and
`originClientAccountId` set to the intended client, and routing reads
`leadTypeKey` only from the association that won. **The intended client account
per form is not determinable from the provider and must come from the account
owner.** Do not infer it from the agent's name.

Conflict check before creating any of these: both `(provider, providerFunnelId)`
and `(provider, parentUrlKey)` are unique, so an auto-observed row may already
exist for a key, created by a lead that already arrived. Query by both keys
first and update the existing row rather than inserting, or the insert fails on
the unique constraint. The `learn-austin-wolfe` key has had no lead since
2026-10-30, so an auto-observed row for it is unlikely but still worth checking.

Alternatively a `campaignRoutingRule` with `matchType: campaign_id` and
`campaignId` set to the form's route key produces a match without an
association. That is what James Torrey and Zach Busch match on today. An
association is the better long-term answer because the GHL association outbox
requires the source-association routing authority, which a rule match does not
supply.

### 10.7 Mapping corrections

Measured by feeding each form's **real webhook body** — read from the provider's
delivery log, so the exact keys SA360 received — through
`resolveIncomingPayloadFields` and `extractSourceAttributesFromPayload`.

Two corrections are made in code, both unambiguous. They ship in their own pull
request rather than here, so they can merge without waiting on the deferred
legacy replay guard this branch also carries:

- **`zippostal` → `zip`.** This is LeadCapture's default key for its Zip/Postal
  field type, so every funnel built with that field posts it. It can only mean a
  postal code.
- **`xxTrustedFormCertUrl` → `trustedform_cert_url`.** TrustedForm's own
  documented hidden-field name. Without it the consent certificate URL was being
  preserved as an unmapped field instead of reaching the canonical attribute,
  on both veteran forms that capture TrustedForm.

Three are deliberately **not** made in code:

- **`campaign` must not be mapped to `campaign_id`,** which section 9
  recommended. There is **no canonical `campaign_id` source attribute to map it
  to**; the typechecker rejects the name. Campaign identity reaches a lead
  through routing — a `campaignRoutingRule` or a source association — not
  through a payload attribute, and `utm_campaign` is a reserved raw key kept as
  metadata precisely so that a display name cannot become an authoritative
  identifier. SA360 separately classifies `utm_campaign` as a loose match type
  the NextGen lane refuses for canary eligibility, so the recommendation would
  have promoted a deliberately-rejected signal to an exact match.

  Independently of that, neither field carries a value. James Torrey's
  `campaign` is a `hiddenUtm` field capturing a URL parameter literally named
  `campaign` while the page passes `utm_campaign`, so **it arrives empty on
  every lead**. Zach Busch's field is correctly named `campaign_id` but the Meta
  URL template does not pass the campaign id, so it is **also empty** — while
  its `adset_id` and `ad_id` do carry real numeric Meta ids. If campaign-level
  attribution is wanted on the payload, the fix is the ad URL template, and it
  would need a canonical attribute added first.
- **`age` must never produce a `date_of_birth`.** Three forms post an age with no
  birthday. No code path derives one, and a test now asserts that an age alone
  yields no `date_of_birth` and that an age never overwrites a supplied one.
  A derived birthday is a fabricated fact about a person.
- **`buttons` and `buttons_copy` must stay unmapped.** These are LeadCapture's
  default keys for a multiple-choice step, so their meaning differs per form and
  per step; two forms' `buttons` are different questions. A test asserts they
  stay unmapped and stay preserved. The provider does send a `buttons_question`
  companion carrying the question text, but **only in its own lead record, not in
  the webhook body**, so SA360 cannot recover the label today. The fix is to
  rename the key on the form, or add the `_question` companion to the
  integration's field mapping.

Remaining gaps, all preserved in `unmappedSourceFieldsJson` and all cross-lane
rather than intake bugs: `tcpa_consent_text` and `time_to_completion_minutes` on
every form; `trustedformCaptureStatus` on the veteran forms; Tori Haskell's
phone-verification block, of which `phone_litigator_risk` is compliance
relevant; and Zach Busch's niche questions `annual_income`, `current_premium`,
`keep_current_doctor`, `coverage_options_for`. These need outbound mapping
decisions that the delivery lane owns. `is_partial_lead` also lands unmapped;
harmless today because partial capture is off on every funnel, latent if it is
ever turned on.

### 10.8 The three disconnected forms

| | Rob Arden `ccce1a2a` | Madison Pimentel `f50a91d3` | Austin Wolfe `7f8863aa` |
| --- | --- | --- | --- |
| SA360 integration | configured, **inactive** | configured, **inactive** | **absent** |
| Still collecting? | **yes, actively** — newest lead Dec 1 at 10:46 AM ET | intermittently — newest Nov 27 at 9:28 PM ET | **no** — newest Oct 30 at 1:05 PM ET |
| Leads to date | 83 | 74 | 680 |
| Supplies `lead_id` | yes | yes | yes |
| Existing GHL path | New Vet GHL trigger | New Vet GHL trigger | Austin GHL webhook |
| Existing Zapier path | yes | yes | yes |
| Duplicate-delivery risk if SA360 delivery were enabled | real | real | real |
| Config required | activate the existing integration | activate the existing integration | create the integration, then activate |

The duplicate-delivery answer for all three: **activating SA360 intake creates
none**, because with no routing rule and no association the lead settles at
`routing_unmatched` and no recorder fires (10.2). The risk arrives only when a
route is configured *and* a delivery flag is on, and then it is a genuine risk
because each form already reaches GoHighLevel twice over — once through its own
GHL trigger and possibly again through its Zapier flow.

Austin Wolfe needs the same integration shape as 9.4, with `parent_url` and
`lead_id` mapped. Because it is receiving no traffic, connecting it proves
nothing and observing it proves nothing; it should be configured last.

### 10.9 First canary

**Recommended first candidate: Rob Arden `ccce1a2a`.** The funnel-identity
question is resolved and does not disqualify it (10.5): the registry entry
belongs to a different, draft funnel and is left untouched. It is the only
disconnected form with live traffic, so activation is observable within hours;
its integration already exists, so activation is a one-switch change and
deactivation is the rollback; and at 83 leads it is the lowest-volume form.

Madison Pimentel is the fallback if Rob Arden is ruled out, on the same
reasoning but with slower traffic. Austin Wolfe is unsuitable: no traffic.

Isolation to establish **before** the switch, all verifiable without changing a
global flag:

1. Confirm no `campaignRoutingRule` matches the Rob Arden route key, and no
   `SourceFunnel` row for `go.lifeinsuranceforvets.com/learn-rob-arden-v2` has
   `associationStatus` confirmed. This is what makes the lead unmatched, and it
   is the isolation. Everything else is a second layer.
2. Record the current values of the three delivery flags. If any is on, the
   isolation in step 1 still holds, but note it — the margin is thinner.
3. Confirm the intake stage is still `normalize_route_proof`, so neither the
   shadow outbox nor the live canary path can run.
4. Leave the provider's Duplicate Lead Check off and partial lead capture off.

Baselines to capture first:

- The funnel's provider-side lead count and newest lead timestamp.
- `intake.data.totals` and `webhookRequests.bySource[]` from
  `GET /admin/v1/delivery-diagnostics/summary`.
- Row counts for `GhlAssociationDispatchOutbox`,
  `ExternalWebhookDeliveryAttempt`, `CompanySheetsDispatchIntent`, and
  `FulfillmentOutbox`. These must not move.

Then, with approval:

1. **One synthetic provider submission** through the provider's own test
   facility. Expect in SA360: one `SourceLeadEvent`; `sourceLeadId` equal to the
   provider's `lead_id` UUID and `sourceLeadIdGenerated` false; `submitted_at`
   distinct from `receivedAt`; `status: routing_unmatched` and a review row.
   An unmatched verdict is a **pass**: it proves intake works and leaves routing
   as a separate, deliberate step.
2. **One resend of the same `lead_id`** from the provider. Expect: still one
   `SourceLeadEvent`, `receivedAt` unchanged, `duplicate: true` in the response,
   and one `idempotent_replay` row in the webhook request log. This exercises
   the NextGen lane's existing idempotency, which is already live — not the
   legacy guard in PR #391.
3. **Duplicate-event verification**: all four intent tables still at their
   baseline counts, and the provider's delivery log showing the SA360 entry at
   HTTP 200 alongside the unchanged GHL and Zapier entries.
4. **Watch one day of real traffic.** Compare the funnel's provider-side lead
   count against SA360's intake count for that route; they should agree. A
   shortfall points at auth or mapping, both visible in the webhook request log.

Cleanup and rollback:

- **Rollback is deactivating the SA360 integration on the funnel.** It is the
  same switch, it affects one form, and it needs no SA360 deploy or flag change.
  The provider keeps delivering to GHL, Zapier, and Meta CAPI throughout, so a
  rollback loses nothing.
- Synthetic leads: delete the `SourceLeadEvent` and its `LeadInventoryItem` and
  `RoutingDryRunDecision` rows by `sourceLeadEventId` and `sourceLeadUid`.
  Nothing else should exist to clean up; if an intent row does exist, stop and
  treat it as a failed canary rather than deleting it.
- Do not enable a delivery flag as part of this canary, and do not add the
  routing rule or association until the intake half is signed off.
