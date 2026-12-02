# Beta cohort delivery readiness (read-only)

A read-only assessment procedure for the next SA360 beta cohort: which configured
clients are ready to receive live leads, whether each destination can actually
accept a write, and what is still unresolved.

This document enables nothing. Every command in it is a read. It does not activate
delivery, write to a CRM or spreadsheet, replay a lead, enable a monitor, or change
a flag. Populating the matrix requires an admin key and does not require any write
credential.

## Why this exists

The delivery chain now answers "was this lead delivered" from stored receipts
(`canonicalGhlDelivery`, `canonicalCompanySheetsDelivery`, `ghlContactReceived`), and
`/admin/v1/delivery-diagnostics` reports those verdicts without a database console.
What was missing was the step before the cohort opens: a single statement, per client,
of whether a lead arriving tomorrow would land, be held, or be silently incomplete.

## Scope and sources of truth

Reuse the existing predicates. Do not re-derive readiness by hand.

| Question | Source of truth | How to read it |
| --- | --- | --- |
| Can this destination accept a write at all? | `evaluateDestinationReadiness` (`destination-readiness.service.ts`) | Admin client detail; `blockers`, `missingConfig`, `issueCodes` |
| Is live delivery authorized? | `isPersistedLiveDestination` (`ghl-destination-authorization.ts`) | `deliveryEnabled`, `deliveryMode`, `clientCutoverApproved`, `internalApprovalStatus` |
| Is the account eligible for unattended GHL delivery? | `clientStatusAllowsUnattendedGhlDelivery` (`ghl-destination-authorization.ts`) | `active` and `onboarding` deliver; `paused` and `archived` are skipped as `client_not_active` |
| Is the account eligible for the campaign Sheets drain? | `ClientAccount.status` (`company-sheets-dispatch.service.ts`, #372) | Only `active`. `onboarding` is **not** drained |
| What happened to recent leads? | `GET /admin/v1/delivery-diagnostics/summary` | `attention` list and `coverage` statements |
| Why did one lead not land? | `GET /admin/v1/delivery-diagnostics/ghl-runs/:runId` | Step statuses, requirement source, retry disposition |
| Is the Sheets mapping the one delivery uses? | `findPublishedColumnMap` (`column-maps.ts`) | A `published` row for the funnel scope, else the `shared` scope |

## Destination readiness gates

A lead reaching intake passes these gates in order. The first one that stops is the
answer for that client. Every gate below is a read of stored configuration.

1. **Routing authority** — the lead must match a confirmed source association.
2. **Destination activation** — `isPersistedLiveDestination`: delivery enabled, mode
   `live`, cutover approved, internal approval approved, and the location matching the
   routed location.
3. **Account status** — `paused` and `archived` accounts are skipped before any GHL
   write. `onboarding` is allowed, because a beta destination is often fully activated
   before the account row is promoted. The campaign Sheets drain is stricter and runs
   only for `active`, so **an `onboarding` client receives GHL leads but no Sheets
   rows**. Confirm which of the two a cohort client is expected to get.
4. **OAuth** — the location must be linked to this client with `connected` status.
5. **Workflow configuration** — a workflow id must exist and the trigger mode must not
   be `none`, otherwise the run is skipped as `workflow_required`.
6. **Runtime mode** — the adapter must be able to run ongoing delivery.
7. **Duplicate risk** — a blocking duplicate decision holds the lead.
8. **Run disposition** — a prior `succeeded`, `partial_success`, or `executing` run is
   held, never repeated.

## Required-operation completeness

A client whose destination sets `workflowStartRequired`, `ownerAssignmentRequired`, or
`customFieldStampRequired` is only ready when that operation can actually complete. A
contact write alone is not a delivery: the run now fails when a required operation did
not complete, which keeps `lead_delivered` from firing and leaves the run resumable so
a replay re-attempts only the missing operation.

Before the cohort opens, confirm for each client with a required workflow that the
workflow id is published in that subaccount for the configured trigger mode. Direct API
enrollment returning `422` is the common beta failure, and the run detail reports it
with the subaccount named.

## The matrix

One row per configured client. Fill it from reads only; leave a cell `unread` rather
than inferring it.

| Column | Value | Where it comes from |
| --- | --- | --- |
| `clientAccountId` | identifier | `ClientAccount` |
| `accountStatus` | `active` / `onboarding` / `paused` / `archived` | `ClientAccount.status` |
| `destinationState` | `live` / `shadow` / `disabled` / `not_approved` / `location_mismatch` / `not_configured` | `ghlDestinationState` |
| `oauth` | `connected` / `revoked` / `probe_required` / `unlinked` | `GhlLocationConnection` + readiness `issueCodes` |
| `workflow` | trigger mode plus whether the id is set and required | `ClientGhlDestination` |
| `requiredOps` | which of workflow / owner / stamp are required | `ClientGhlDestination` |
| `opportunity` | enabled plus whether pipeline and stage are set | `ClientGhlDestination` |
| `sheetsMap` | `published` / `draft_only` / `none`, with the published `mapVersion` | `ClientSheetColumnMap` |
| `sheetsDispatch` | enabled plus the `campaignDispatchNotBefore` cutoff | `CompanySheetsDestination` |
| `recentAttention` | diagnostics `attention` classes in the last 7 days | diagnostics summary |
| `verdict` | `GO` / `HOLD` with the first failing gate | derived from the above |

A row is `GO` only when every gate passes, each required operation is configured and
reachable, and the last 7 days show no `attention` class for that client.

## How to populate it (read-only)

```bash
export SA360_ADMIN_KEY=...             # environment only; never on the command line
export SA360_API_BASE_URL=https://<api-host>

# Cohort-wide picture and the attention list.
node scripts/delivery-diagnostics.readonly.mjs summary --window 7d

# One client.
node scripts/delivery-diagnostics.readonly.mjs summary --client <clientAccountId> --window 7d

# Named failures for that client, then the detail of each run.
node scripts/delivery-diagnostics.readonly.mjs runs --client <clientAccountId> --status failed
node scripts/delivery-diagnostics.readonly.mjs run <runId> [<runId> ...]
```

The CLI is GET-only, requires HTTPS outside loopback, follows no redirects, and never
prints the key. Destination configuration, the Sheets map version, and the account
status come from the Admin C.O.C. client detail, which is also a read.

## Reading the attention classes

| Class | Beta meaning | Blocks the cohort? |
| --- | --- | --- |
| `delivered_complete` | Delivered | No |
| `delivered_optional_warnings` | Delivered; an optional step needs config | No |
| `contact_delivered_required_workflow_incomplete` | Contact written, required workflow not enrolled | **Yes** — the lead is not delivered |
| `contact_delivered_workflow_requirement_unrecorded` | Requirement not recorded on the run; status is unverified, not guessed | **Yes** until the requirement is recorded |
| `contact_not_verified` | No proven contact receipt | **Yes** |
| `terminal_required_step_failure` | A required step failed and no retry is pending | **Yes** |
| `retryable_failure` | Failed with an automatic retry pending | Watch |
| `held_uncertain` | The remote outcome is unknown and is deliberately not repeated | **Yes** — needs an operator read in GHL |
| `intentional_non_delivery` | Shadow, disabled, not approved, or a non-active client | No |
| `settled_without_run_unexplained` | Settled with no run on a live destination | **Yes** |

## Unresolved blockers for this cohort

These are open at the time of writing and need a decision or a read that this lane
cannot perform.

1. **No production read was performed.** No admin key was available in this
   environment, so the matrix above is unpopulated. Every client row is `unread`. The
   procedure is verified against local tests only; nothing here asserts production
   behavior.
2. **Workflow publication per subaccount is unverified.** Whether each beta
   subaccount's required workflow is published for direct API enrollment can only be
   confirmed in GHL. A `422` on enrollment is reported with the subaccount named, but
   it is reported after the fact.
3. **`held_uncertain` rows need a human read.** By design an uncertain remote outcome
   is never repeated automatically. Clearing one requires looking at the contact in
   GHL and then releasing or abandoning it.
4. **Account status convention, and the two channels disagree on it.** GHL delivers
   to `onboarding`; the campaign Sheets drain does not. That divergence is deliberate
   and now recorded in both places, but it means an `onboarding` cohort client is
   half-covered. Decide per client whether `onboarding` means "receiving leads". If it
   does not, leave the destination un-activated rather than relying on the status.
5. **Sheets and GHL remain independent channels.** A canonical Sheets delivery does
   not imply a canonical GHL delivery and neither retries the other. A cohort that
   expects both needs both rows of the matrix to read `GO`.

## Canary sequence

Run this in order, one client at a time, and stop at the first failure.

1. Confirm the client row reads `GO` on every column above.
2. With delivery still inactive, read `summary --client <id> --window 7d` and record the
   counts. This is the before picture.
3. Activate exactly one client by the existing cutover procedure
   (`docs/operations/pilot-client-cutover-runbook.md`). That activation is a deliberate
   operator action and is out of scope for this document.
4. Within five minutes of the first live lead, read `runs --client <id>` and then
   `run <runId>`. Confirm `delivered_complete`, a contact external id, and — where the
   workflow is required — a workflow receipt with outcome `completed`.
5. If the run reads `contact_delivered_required_workflow_incomplete`, stop. The contact
   exists in the CRM and the workflow did not run. Fix the workflow configuration
   before the next lead; do not replay.
6. After the first lead lands cleanly, hold for ten leads before adding the next client,
   re-reading `summary` each time.
