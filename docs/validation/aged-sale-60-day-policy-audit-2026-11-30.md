# SA360 aged-sale 60-day policy audit

Date: 2026-11-30
Sprint: LAL-2026-W49
Scope: read-only audit plus fail-closed enforcement; no production writes or migrations

## Executive decision

A lead may be sold as aged inventory only after **60 elapsed 24-hour days**
from the inventory item's linked SA360 receipt. The authoritative clock for an
inventory item is the `SourceLeadEvent.receivedAt` reached through
`LeadInventoryItem.sourceLeadEventId`; it is not claimed to be the
identity-wide earliest receipt.

`LeadInventoryItem.generatedAt` remains the original lead-generation timestamp.
It still determines reporting age, commerce pricing tiers, and the buyer CSV
`lead_date`; it no longer satisfies the minimum SA360 dwell requirement by
itself.

## Timestamp provenance

| Intake path | Linked SA360 receipt source | Behavior |
| --- | --- | --- |
| Normal webhook/campaign inventory | Linked `SourceLeadEvent.receivedAt` | Set when SA360 records the source event. |
| Same-event retry | Existing linked event receipt | Clock does not move. |
| Source-id or identity duplicate | Existing `LeadInventoryItem.sourceLeadEventId` | Inventory reuse does not repoint the item, so the clock does not reset. |
| Admin aged CSV import | Import-created event receipt | Historical lead age does not bypass the 60-day SA360 hold. |
| Aged master bulk CLI | `evaluatedAt` persisted as the import event receipt | Historical inventory begins its SA360 clock at the import run. |
| Missing or invalid linked receipt | None usable | Fail closed. |

Known limitation: the linked receipt is not an identity-wide minimum. An
earlier source event that never produced inventory and is not the event linked
by the inventory item is not inferred through phone/email payload scans. Such
inference would be expensive, could join unrelated people, and would silently
backfill uncertain history. If the business requires the earliest event across
all such records, add a dedicated nullable
`firstSa360EntryAt` field through the Auth/Account migration lane and populate
only verified rows.

## Policy decision matrix

| Case | Result | Rationale |
| --- | --- | --- |
| 59 elapsed days since linked receipt | Hold | Minimum not reached. |
| Exact 60-day instant | Eligible for this gate | Inclusive instant boundary; all other gates still apply. |
| 61 elapsed days | Eligible for this gate | Minimum exceeded. |
| Different timezone offsets representing the same instant | Same result | Epoch-duration calculation; no local calendar or DST math. |
| Missing/invalid receipt | Block | Fail closed; do not infer from `createdAt`, `updatedAt`, or `generatedAt`. |
| Historical lead imported 10 days ago | Hold | Original generation date remains reporting/pricing data only. |
| Duplicate/retry received yesterday for inventory whose linked receipt is 61 days old | Eligible for this gate | Canonical linked event remains unchanged. |
| Sold/committed inventory | Blocked by existing status/history gates | The new predicate does not weaken sold-lead exclusions. |
| Prior delivery to the same buyer | Blocked by existing buyer fingerprint history | Buyer deduplication remains composed after the new gate. |
| Protected agent or same-origin client | Blocked by existing protection gates | No protection was removed or redefined. |
| Cancelled, paused, completed, or inactive order | Blocked by existing order lifecycle gates | Client/order policy is unchanged. |
| Active order with an existing under-60-day reservation | Reservation is not mutated; export/release blocks | No silent grandfathering and no destructive repair. |
| Existing released historical package | Unchanged | Idempotent delivered history is not re-opened or repriced. |

## Enforcement map

Before this change, commercial age used `generatedAt` and became purchasable in
the first 30-day pricing bucket. A historical lead imported into SA360 could
therefore be immediately selectable.

After this change:

- Selection applies a SQL receipt cutoff and the centralized predicate.
- Reservation revalidates the linked receipt under the inventory row lock.
- Buyer-specific portal/API availability applies the same cutoff.
- CSV preview and package creation revalidate the cutoff.
- Order release revalidates unreleased allocations before any mutation.
- Live facet availability and snapshot rebuild availability use the cutoff.
- Admin aged-available counts use the cutoff.
- Pricing tiers and the original lead date remain based on `generatedAt`.
- Existing sold, commerce-excluded, consent/quality, origin-client,
  protected-agent, buyer-history, and within-batch deduplication gates remain.

The historical catalog projection remains an informational ownership/census
read model and is not fulfillment authority. It is intentionally not rewritten
as a 60-day eligibility cache.

## Fresh holds and pricing

The existing 0–9 day fresh hold, 10–29 day semi-fresh hold, and 30+ day pricing
tiers describe original lead age. They are preserved because the business
decision did not authorize repricing. The new 60-day SA360 dwell predicate is
an additional sale gate: a row may have a valid aged price tier while still
being held from sale.

The ingestion-owned `commerceEligible` tracking snapshot still describes the
generated-age lifecycle and is not fulfillment authority. Renaming or extending
that informational field is a separate Ingestion-lane dependency to avoid
changing its established contract in this PR.

## Inventory impact assessment

A read-only query ran against the provisioned local `127.0.0.1` database. It
contained no inventory:

| Aggregate | Local result |
| --- | ---: |
| Inventory rows | 0 |
| Previous proxy-eligible rows | 0 |
| New proxy-eligible rows | 0 |
| Newly held rows | 0 |
| Open allocations under 60 days | 0 |
| Imported rows newly held | 0 |

No production dataset or production credentials were used, so production
impact is **unknown**. Before enablement or merge approval, an authorized
operator should run the equivalent aggregate-only query against a read replica
or approved read-only production connection and review:

1. available aged rows newly held;
2. open reservations under 60 elapsed days;
3. unreleased export packages containing under-60-day inventory;
4. historical imports grouped by import batch and receipt date.

Do not mutate, backfill, grandfather, cancel, or reprice any of those rows as
part of the assessment.

## Migration and configuration

- Database migration: none.
- Backfill: none.
- New environment variables or flags: none.
- Existing selection/export feature flags remain unchanged.
- Potential future migration: nullable verified `firstSa360EntryAt`, only if
  product requires identity-wide history earlier than the linked source event.

## Security and regression risks

- Receipt timestamps are server-side data; no PII or timestamp values are added
  to client responses.
- Aggregate diagnostics add only counts.
- The source-event receipt index supports the cutoff, but relation filtering
  may still alter query plans on very large inventory. Review production
  `EXPLAIN` output before high-volume release.
- Open PR #188 modifies selection, availability, CSV, and diagnostic files for
  provenance enforcement. Whichever PR merges second must rebase and rerun the
  full API suite.
- Open PR #158 consumes facet availability for the portal map. Rebase it after
  this policy lands so its displayed counts use the new gate.
- PR #174 also overlaps `inventory-selection.service.ts`.

## Rollback

Revert the policy-enforcement commit(s) and rebuild the API/admin application.
No data rollback, migration rollback, cache rewrite, or order repricing is
required. Rebuild the facet snapshot after rollback only if operators need
cached availability to immediately match the reverted code; the old snapshot
rows contain aggregates only.
