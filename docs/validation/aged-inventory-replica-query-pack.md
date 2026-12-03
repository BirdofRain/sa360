# SA360 aged-inventory replica query pack

Prepared: November 30, 2026  
Refreshed: December 1, 2026 against PR head `91a6424fc2b5bf26de2aa5de5bb55ac9ca8c6a6c`  
Status: **AUTHORIZED FOR R01; NOT EXECUTED BY A02; VALIDATED LOCALLY**  
Implementation under review: [draft PR #389](https://github.com/BirdofRain/sa360/pull/389)

## R01 execution handoff

Run from the repository root at PR #389's exact head. Do not copy SQL out of
the Markdown; use these committed, mechanically extracted files:

- `docs/validation/aged-inventory-replica-preflight.sql` — Section 0;
- `docs/validation/aged-inventory-replica-plans.sql` — Section 5, plain
  `EXPLAIN` only; and
- `docs/validation/aged-inventory-replica-impact.sql` — the validated Section 1
  aggregate.

The role must be bound to a production read replica and have only `CONNECT`,
`SELECT` on `LeadAgeBandDefinition`, `LeadInventoryItem`, `InventoryLot`,
`SourceLeadEvent`, `LeadProof`, `LeadVerificationResult`, `LeadAllocation`, and
`LeadDeliveryExportPackage`, plus permission to call `current_setting`,
`CURRENT_TIMESTAMP`, and `pg_is_in_recovery()`. It must have no write, DDL,
sequence-write, role-management, or replication-control privilege.

Use the existing authorized `pg_service` entry and `.pgpass`/equivalent; do not
put credentials in the command line. Set the approved secure output directory,
then run exactly:

```bash
: "${SA360_READONLY_PGSERVICE:?set to the existing authorized read-only pg_service name}"
: "${SA360_AUDIT_OUTPUT_DIR:?set to the approved secure aggregate-output directory}"
umask 077
mkdir -p "$SA360_AUDIT_OUTPUT_DIR"
export PGOPTIONS='-c default_transaction_read_only=on'

PGSERVICE="$SA360_READONLY_PGSERVICE" \
  psql -X --no-psqlrc --set=ON_ERROR_STOP=1 \
  --file=docs/validation/aged-inventory-replica-preflight.sql \
  >"$SA360_AUDIT_OUTPUT_DIR/aged-inventory-preflight.txt"

PGSERVICE="$SA360_READONLY_PGSERVICE" \
  psql -X --no-psqlrc --set=ON_ERROR_STOP=1 \
  --file=docs/validation/aged-inventory-replica-plans.sql \
  >"$SA360_AUDIT_OUTPUT_DIR/aged-inventory-plans.txt"

PGSERVICE="$SA360_READONLY_PGSERVICE" \
  psql -X --no-psqlrc --quiet --set=ON_ERROR_STOP=1 --csv \
  --file=docs/validation/aged-inventory-replica-impact.sql \
  >"$SA360_AUDIT_OUTPUT_DIR/aged-inventory-impact.csv"
```

Stop before the next command if any prior command exits nonzero, preflight does
not show `transaction_read_only = on`, physical-replica access does not show
`pg_is_in_recovery = true`, or a plan meets a documented stop condition. The
preflight and plans set a 15-second statement timeout. Section 1 sets a
30-second statement timeout, 2-second lock timeout, 45-second idle timeout,
`REPEATABLE READ READ ONLY`, and ends with `ROLLBACK`.

Expected output:

- `aged-inventory-preflight.txt`: one safety row plus transaction command
  tags; it authorizes no business interpretation.
- `aged-inventory-plans.txt`: plain plan text only, never `ANALYZE`; review
  estimated rows/cost, broad scans, sort/hash spill risk, and replica health.
- `aged-inventory-impact.csv`: one header and one aggregate data row. It
  contains no row ids or consumer PII.

Interpret the aggregate columns as follows:

| Column | Interpretation |
| --- | --- |
| `inventory_scope` | Current aged and aged-available status census; not canonical buyer eligibility. |
| `selection_prefilter_impact` | Global SQL prefilter before/after/removed counts and estimated inventory list value; this is the primary nationwide proxy, not realized revenue. |
| `live_facet_impact` | Static live-facet before/after/removed counts. |
| `removed_by_generated_age_pricing_tier` | Removed count and list-value cents by the unchanged generated-age pricing tiers. |
| `historical_import_impact` | Aggregate historical-import before/after/removed counts and list value; the validated statement does not break this out by batch or receipt date. |
| `receipt_evidence` | Counts by verified, missing association, missing timestamp, or implausibly future linked-receipt evidence; non-verified classes fail closed. |
| `open_reservation_impact` | Actual open allocation count and distinct affected order count; do not cancel or mutate them. |
| `unreleased_package_impact` | Exact package/allocation/order membership counts from `allocationIdsJson`; do not release or mutate them. |
| `disputed_188_leadcapture_cohort` | Separate #188 cohort only; do not merge #188 conclusions into the main count. |
| `canonical_eligibility_omissions` | Explicit predicates that still require buyer/request runtime context; `canonical_buyer_eligible_count` is intentionally `null`. |

Treat timeout, cancellation, missing output, or more/less than one aggregate
row as an incomplete audit, never as zero impact. Return only these aggregate
artifacts through the approved channel.

## Purpose and authorization boundary

This pack measures the aggregate effect of the proposed 60-elapsed-day gate
from each inventory item's **linked SA360 receipt**
(`LeadInventoryItem.sourceLeadEventId -> SourceLeadEvent.receivedAt`). The
linked receipt is not assumed to be the identity-wide earliest SA360 receipt.

Samuel has authorized this exact aggregate-only pack for R01, conditional on:

1. the specific read replica and read-only database role;
2. an operator to execute these exact statements;
3. the statement-timeout budget; and
4. where aggregate results and plans may be retained.

Do not run this pack on a writable production primary. Do not remove
`READ ONLY`, increase the timeout, add `ANALYZE`, return row identifiers, or
join/output consumer payload fields without separate approval.

Required database access is the minimum replica role that can `CONNECT` and
`SELECT` the named SA360 tables and call `current_setting`,
`CURRENT_TIMESTAMP`, and `pg_is_in_recovery()`. It must have no `INSERT`,
`UPDATE`, `DELETE`, `TRUNCATE`, DDL, sequence-write, role-management, or
replication-control privilege. Database/session policy must enforce read-only
behavior independently of this document.

The pack performs no writes, backfills, grandfathering, repricing, reservation
changes, package changes, cache rebuilds, or migrations. It has not been run
against production or a production replica.

## Interpretation limits

- There is no buyer-independent canonical eligible-inventory count. The
  canonical selector requires a buyer, requested niche/state/bucket cell,
  protected-agent evaluation, origin reconciliation, payload quality,
  buyer-delivery history, and FCFS request-order deduplication.
- The corrected audit therefore reports two exact path-level aggregates:
  the global SQL selection prefilter and live-facet static availability. It
  returns `canonical_buyer_eligible_count: null`, quantifies the rows still
  requiring runtime classification, and names every omitted predicate. These
  aggregates must not be relabeled canonical buyer eligibility.
- `generatedAt <= evaluated_at - 30 days` preserves the existing first priced
  aged tier. It is not changed to 60 days; pricing is out of scope.
- “Affected allocation/package” means its linked receipt evidence fails
  closed or is newer than the inclusive 60-day cutoff. The query counts exact
  allocation membership; it does not decide remediation.
- The disputed LeadCapture query exactly counts the #188 canonical exception
  cohort (unstamped, both providers LeadCapture, non-CSV). The separate direct
  `sourceCampaignId` signal is diagnostic only, not a lower or upper bound on
  application reconciliation: the application also applies precedence across
  payload form ids, normalized parent URLs, and hosted-page slugs. No row-level
  payload is returned.

## R01 source review and overlap boundary

The review searched the repository, this existing pack, PR #174's R01 audit
files, and the available R01 audit transcript. The transcript contained a
runbook whose second statement referenced an expired `cohort` CTE. PR #174
contains a buyer-context TypeScript classifier, but not a safe replacement for
this aggregate: it predates #389's 60-day rule and requires a buyer/request
context. The remaining defects Samuel listed were treated as authoritative
review requirements even where the exact draft was not preserved in the
accessible artifact.

No code from #174, #188, or #158 is merged or required by this pack. #188 is
represented only by a separate aggregate cohort. #174 remains off the merge
path, and #158 remains unre-based.

## 0. Operator preflight

Connect using the approved replica endpoint and approved read-only role. Do not
put credentials in command history or in this document. The operator must stop
if `transaction_read_only` is not `on` or `pg_is_in_recovery` is not `true`
unless Samuel separately approves a non-recovery read replica architecture.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '30s';

SELECT
  current_setting('transaction_read_only') AS transaction_read_only,
  current_setting('server_version') AS server_version,
  pg_is_in_recovery() AS is_physical_replica,
  current_database() IS NOT NULL AS database_resolved,
  CURRENT_TIMESTAMP AS evaluated_at;

ROLLBACK;
```

Expected safety result: `transaction_read_only = on`. For a physical streaming
replica, `is_physical_replica = true`. This query discloses no consumer data.

## 1. Corrected aggregate impact audit — SUPERSEDED, do not execute

> **Superseded by Section 6.** This statement timed out twice against production
> at the approved 30-second limit. It is retained only as the definition of
> record for the metrics. Execute
> `aged-inventory-replica-impact-optimized.sql` instead, which computes the same
> ten metric blocks with identical results.

This is the statement Samuel should authorize. It corrects the reported R01
draft defects:

1. every CTE and result is in one SQL statement, so no CTE crosses a statement
   boundary;
2. linked receipt evidence uses a `LEFT JOIN`, preserving missing associations;
3. reservation counts are real aggregates, with no zero-multiplied placeholder;
4. missing event, missing timestamp, and implausibly future timestamp are
   separate classes and all fail closed;
5. unreleased package impact expands `allocationIdsJson` and joins exact
   allocation membership, deduplicating repeated ids; and
6. SQL-prefilter and facet estimates are explicitly separated from canonical
   buyer eligibility, with runtime omissions quantified.

| Prior issue | Corrected evidence in Section 1 |
| --- | --- |
| CTE referenced by later SQL statements | One `WITH ... SELECT` statement produces every aggregate; `ROLLBACK` follows immediately. |
| Inner join hides missing source-event association | `inventory_evidence` uses `LEFT JOIN "SourceLeadEvent"` and classifies `e.id IS NULL`. |
| Null linked receipt not explicit | `receipt_evidence_class` emits `missing_linked_received_at`; `passes_linked_receipt_gate` returns `false`. |
| Reservation placeholder rather than a count | `open_reservations` selects actual allocation rows; output uses real `COUNT(*)` and `COUNT(DISTINCT order_id)`. |
| Package impact inferred from order | `package_members` expands `allocationIdsJson`, deduplicates package/allocation pairs, then joins exact allocation and inventory ids. |
| Proxy labeled canonical | Selection-prefilter and live-facet results have explicit non-canonical labels; canonical buyer count is `null`, and omitted runtime predicates are returned. |

The five generated-age prices are unchanged. The resulting cents are
**estimated inventory list value**, not booked revenue and not actual revenue
loss. No sale, conversion, collectability, or replacement-supply probability
is inferred.

The linked event remains authoritative even if another event exists for the
same person or source id. This query does not reinterpret identity-wide event
history as the clock. “Ambiguous” here is limited to an implausibly future
value on the linked receipt; missing/null/future values fail closed.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

WITH
params AS (
  SELECT
    CURRENT_TIMESTAMP AS evaluated_at,
    CURRENT_TIMESTAMP - INTERVAL '30 days' AS priced_age_cutoff,
    CURRENT_TIMESTAMP - INTERVAL '60 days' AS linked_receipt_cutoff,
    CURRENT_TIMESTAMP + INTERVAL '5 minutes' AS receipt_future_tolerance
),
active_holds AS (
  SELECT DISTINCT a."leadInventoryItemId" AS item_id
  FROM "LeadAllocation" a
  WHERE a."leadInventoryItemId" IS NOT NULL
    AND a.status IN ('reserved', 'delivering', 'committed', 'review_required')
),
inventory_evidence AS (
  SELECT
    i.id,
    i."inventoryClass"::text = 'aged' AS is_aged_inventory,
    (
      i."inventoryClass"::text = 'aged'
      AND i.status::text = 'available'
    ) AS is_aged_available,
    i."sourceProvider"::text AS item_source_provider,
    i."quarantineReason",
    i."withdrawnAt",
    i."expiredAt",
    i."fulfillmentCount",
    i."maxFulfillments",
    i."originClientAccountId",
    i."phoneFingerprint",
    i."emailFingerprint",
    e."sourceProvider"::text AS event_source_provider,
    e."sourceSystem"::text AS event_source_system,
    p."proofStatus"::text AS proof_status_raw,
    v."verificationStatus"::text AS verification_status_raw,
    v."duplicateStatus"::text AS duplicate_status_raw,
    LOWER(BTRIM(COALESCE(
      NULLIF(e."enrichmentMetadataJson"->>'sourceLane', ''),
      CONCAT(e."sourceProvider"::text, '_', e."sourceSystem"::text)
    ))) AS proof_lane,
    h.item_id IS NOT NULL AS has_active_hold,
    CASE
      WHEN e.id IS NULL THEN 'missing_linked_event'
      WHEN e."receivedAt" IS NULL THEN 'missing_linked_received_at'
      WHEN e."receivedAt" > prm.receipt_future_tolerance
        THEN 'ambiguous_future_linked_received_at'
      ELSE 'verified_linked_received_at'
    END AS receipt_evidence_class,
    CASE
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '90 days'
        THEN 'COMMERCE_1_3_MO'
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '180 days'
        THEN 'COMMERCE_3_6_MO'
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '270 days'
        THEN 'COMMERCE_6_9_MO'
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '365 days'
        THEN 'COMMERCE_9_12_MO'
      ELSE 'COMMERCE_12_MO_PLUS'
    END AS pricing_age_tier,
    CASE
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '90 days' THEN 600
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '180 days' THEN 400
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '270 days' THEN 300
      WHEN i."generatedAt" > prm.evaluated_at - INTERVAL '365 days' THEN 200
      ELSE 100
    END AS list_price_cents,
    (
      e."sourceType"::text = 'bulk_import'
      OR e."sourceSystem"::text IN ('csv_import', 'google_sheet_import')
      OR e."bulkImportId" IS NOT NULL
    ) AS is_historical_import,
    (
      i."inventoryClass"::text = 'aged'
      AND i.status::text = 'available'
      AND lot.status::text = 'active'
      AND i."commerceExcludedAt" IS NULL
      AND i."generatedAt" <= prm.priced_age_cutoff
      AND i."normalizedState" IN (
        'AL','AK','AZ','AR','CA','CO','CT','DE','FL','GA','HI','ID','IL',
        'IN','IA','KS','KY','LA','ME','MD','MA','MI','MN','MS','MO','MT',
        'NE','NV','NH','NJ','NM','NY','NC','ND','OH','OK','OR','PA','RI',
        'SC','SD','TN','TX','UT','VT','VA','WA','WV','WI','WY','DC'
      )
      AND COALESCE(e."sourceRouteKey", '') <> 'company_sheets_internal_pilot'
      AND COALESCE(e."enrichmentMetadataJson"->>'recordClass', '')
        <> 'company_sheets_internal_pilot'
      AND COALESCE(e."enrichmentMetadataJson"->>'intake', '')
        <> 'company_sheets_internal_pilot'
    ) AS is_selection_prefilter_before,
    CASE
      WHEN e.id IS NULL THEN false
      WHEN e."receivedAt" IS NULL THEN false
      WHEN e."receivedAt" > prm.receipt_future_tolerance THEN false
      ELSE e."receivedAt" <= prm.linked_receipt_cutoff
    END AS passes_linked_receipt_gate
  FROM "LeadInventoryItem" i
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  LEFT JOIN "LeadProof" p ON p."leadUid" = e."sourceLeadUid"
  LEFT JOIN "LeadVerificationResult" v ON v."leadUid" = e."sourceLeadUid"
  LEFT JOIN active_holds h ON h.item_id = i.id
  CROSS JOIN params prm
),
classified AS (
  SELECT
    ev.*,
    (
      ev.is_selection_prefilter_before
      AND ev.passes_linked_receipt_gate
    ) AS is_selection_prefilter_after,
    (
      ev.is_selection_prefilter_before
      AND NOT ev.has_active_hold
      AND ev."quarantineReason" IS NULL
      AND ev."withdrawnAt" IS NULL
      AND (ev."expiredAt" IS NULL OR ev."expiredAt" > prm.evaluated_at)
      AND ev."fulfillmentCount" < ev."maxFulfillments"
      AND COALESCE(ev.proof_status_raw, 'UNREVIEWED')
        NOT IN ('REJECTED', 'PROOF_MISSING')
      AND (
        COALESCE(ev.proof_status_raw, 'UNREVIEWED') = 'PROOF_ATTACHED'
        OR ev.proof_lane NOT IN ('leadcapture_io', 'leadconduit_facebook')
      )
      AND COALESCE(ev.verification_status_raw, 'UNCHECKED') = 'PASSED'
      AND COALESCE(ev.duplicate_status_raw, 'UNCHECKED') = 'UNIQUE'
    ) AS is_live_facet_before
  FROM inventory_evidence ev
  CROSS JOIN params prm
),
removed_by_tier AS (
  SELECT
    pricing_age_tier,
    list_price_cents,
    COUNT(*)::bigint AS removed_inventory_count,
    SUM(list_price_cents)::bigint AS estimated_list_value_cents
  FROM classified
  WHERE is_selection_prefilter_before
    AND NOT passes_linked_receipt_gate
  GROUP BY pricing_age_tier, list_price_cents
),
historical_import_impact AS (
  SELECT
    COUNT(*) FILTER (
      WHERE is_historical_import AND is_selection_prefilter_before
    )::bigint AS before_count,
    COUNT(*) FILTER (
      WHERE is_historical_import AND is_selection_prefilter_after
    )::bigint AS after_count,
    COUNT(*) FILTER (
      WHERE is_historical_import
        AND is_selection_prefilter_before
        AND NOT passes_linked_receipt_gate
    )::bigint AS removed_count,
    COALESCE(SUM(list_price_cents) FILTER (
      WHERE is_historical_import
        AND is_selection_prefilter_before
        AND NOT passes_linked_receipt_gate
    ), 0)::bigint AS removed_estimated_list_value_cents
  FROM classified
),
open_reservations AS (
  SELECT
    a.id AS allocation_id,
    a."leadOrderId" AS order_id,
    c.receipt_evidence_class,
    c.passes_linked_receipt_gate
  FROM "LeadAllocation" a
  JOIN classified c ON c.id = a."leadInventoryItemId"
  WHERE a.status IN ('reserved', 'delivering', 'review_required')
),
package_members AS (
  SELECT DISTINCT
    pkg.id AS package_id,
    pkg."leadOrderId" AS order_id,
    member.allocation_id
  FROM "LeadDeliveryExportPackage" pkg
  CROSS JOIN LATERAL jsonb_array_elements_text(
    CASE
      WHEN jsonb_typeof(pkg."allocationIdsJson"::jsonb) = 'array'
        THEN pkg."allocationIdsJson"::jsonb
      ELSE '[]'::jsonb
    END
  ) AS member(allocation_id)
  WHERE pkg."spreadsheetDeliveredAt" IS NULL
),
unreleased_package_impact AS (
  SELECT
    pm.package_id,
    pm.order_id,
    a.id AS allocation_id,
    c.receipt_evidence_class,
    c.passes_linked_receipt_gate
  FROM package_members pm
  JOIN "LeadAllocation" a ON a.id = pm.allocation_id
  JOIN classified c ON c.id = a."leadInventoryItemId"
),
disputed_188 AS (
  SELECT *
  FROM classified c
  WHERE c."originClientAccountId" IS NULL
    AND c.item_source_provider = 'leadcapture_io'
    AND c.event_source_provider = 'leadcapture_io'
    AND c.event_source_system <> 'csv_import'
),
receipt_quality AS (
  SELECT
    receipt_evidence_class,
    COUNT(*)::bigint AS inventory_count,
    COUNT(*) FILTER (WHERE is_selection_prefilter_before)::bigint
      AS selection_prefilter_before_count
  FROM classified
  GROUP BY receipt_evidence_class
)
SELECT
  (SELECT evaluated_at FROM params) AS evaluated_at,
  jsonb_build_object(
    'current_aged_inventory_count',
      COUNT(*) FILTER (WHERE is_aged_inventory),
    'current_aged_available_count',
      COUNT(*) FILTER (WHERE is_aged_available),
    'label',
      'status census only; not canonical buyer eligibility'
  ) AS inventory_scope,
  jsonb_build_object(
    'label', 'global SQL selection prefilter; not canonical buyer eligibility',
    'before_linked_receipt_gate',
      COUNT(*) FILTER (WHERE is_selection_prefilter_before),
    'after_linked_receipt_gate',
      COUNT(*) FILTER (WHERE is_selection_prefilter_after),
    'removed_by_linked_receipt_gate',
      COUNT(*) FILTER (
        WHERE is_selection_prefilter_before
          AND NOT passes_linked_receipt_gate
      ),
    'removed_estimated_list_value_cents',
      COALESCE(SUM(list_price_cents) FILTER (
        WHERE is_selection_prefilter_before
          AND NOT passes_linked_receipt_gate
      ), 0)
  ) AS selection_prefilter_impact,
  jsonb_build_object(
    'label', 'live facet static availability; not canonical buyer eligibility',
    'before_linked_receipt_gate',
      COUNT(*) FILTER (WHERE is_live_facet_before),
    'after_linked_receipt_gate',
      COUNT(*) FILTER (
        WHERE is_live_facet_before AND passes_linked_receipt_gate
      ),
    'removed_by_linked_receipt_gate',
      COUNT(*) FILTER (
        WHERE is_live_facet_before AND NOT passes_linked_receipt_gate
      )
  ) AS live_facet_impact,
  COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'pricing_tier', pricing_age_tier,
        'unit_list_price_cents', list_price_cents,
        'removed_inventory_count', removed_inventory_count,
        'estimated_list_value_cents', estimated_list_value_cents
      )
      ORDER BY list_price_cents DESC
    )
    FROM removed_by_tier
  ), '[]'::jsonb) AS removed_by_generated_age_pricing_tier,
  (SELECT to_jsonb(h) FROM historical_import_impact h) AS historical_import_impact,
  COALESCE((
    SELECT jsonb_agg(
      jsonb_build_object(
        'receipt_evidence_class', receipt_evidence_class,
        'inventory_count', inventory_count,
        'selection_prefilter_before_count', selection_prefilter_before_count
      )
      ORDER BY receipt_evidence_class
    )
    FROM receipt_quality
  ), '[]'::jsonb) AS receipt_evidence,
  jsonb_build_object(
    'open_allocation_count',
      (SELECT COUNT(*) FROM open_reservations),
    'affected_open_allocation_count',
      (SELECT COUNT(*) FROM open_reservations WHERE NOT passes_linked_receipt_gate),
    'affected_open_order_count',
      (SELECT COUNT(DISTINCT order_id) FROM open_reservations
       WHERE NOT passes_linked_receipt_gate)
  ) AS open_reservation_impact,
  jsonb_build_object(
    'unreleased_package_count',
      (SELECT COUNT(DISTINCT package_id) FROM unreleased_package_impact),
    'exact_allocation_membership_count',
      (SELECT COUNT(DISTINCT allocation_id) FROM unreleased_package_impact),
    'affected_unreleased_package_count',
      (SELECT COUNT(DISTINCT package_id) FROM unreleased_package_impact
       WHERE NOT passes_linked_receipt_gate),
    'affected_exact_allocation_count',
      (SELECT COUNT(DISTINCT allocation_id) FROM unreleased_package_impact
       WHERE NOT passes_linked_receipt_gate),
    'affected_order_count',
      (SELECT COUNT(DISTINCT order_id) FROM unreleased_package_impact
       WHERE NOT passes_linked_receipt_gate)
  ) AS unreleased_package_impact,
  jsonb_build_object(
    'cohort_count', (SELECT COUNT(*) FROM disputed_188),
    'selection_prefilter_before_count',
      (SELECT COUNT(*) FROM disputed_188 WHERE is_selection_prefilter_before),
    'selection_prefilter_after_count',
      (SELECT COUNT(*) FROM disputed_188 WHERE is_selection_prefilter_after),
    'removed_by_linked_receipt_gate_count',
      (SELECT COUNT(*) FROM disputed_188
       WHERE is_selection_prefilter_before AND NOT passes_linked_receipt_gate)
  ) AS disputed_188_leadcapture_cohort,
  jsonb_build_object(
    'canonical_buyer_eligible_count', NULL,
    'rows_still_requiring_runtime_buyer_classifier',
      COUNT(*) FILTER (WHERE is_selection_prefilter_after),
    'origin_stamped_rows_in_after_prefilter',
      COUNT(*) FILTER (
        WHERE is_selection_prefilter_after
          AND "originClientAccountId" IS NOT NULL
      ),
    'origin_unstamped_rows_in_after_prefilter',
      COUNT(*) FILTER (
        WHERE is_selection_prefilter_after
          AND "originClientAccountId" IS NULL
      ),
    'stored_identity_fingerprints_missing_in_after_prefilter',
      COUNT(*) FILTER (
        WHERE is_selection_prefilter_after
          AND "phoneFingerprint" IS NULL
          AND "emailFingerprint" IS NULL
      ),
    'omitted_runtime_predicates',
      jsonb_build_array(
        'live proof and verification gate (reported separately in live_facet_impact)',
        'active-hold, capacity, and expiration gate (reported separately in live_facet_impact)',
        'buyer-specific origin reconciliation',
        'protected-agent normalized owner matching',
        'payload buyer-readiness and consent quality',
        'same-buyer delivery and external-receipt suppression',
        'within-request identity deduplication',
        'requested niche, state, and bucket cell'
      )
  ) AS canonical_eligibility_omissions
FROM classified;

ROLLBACK;
```

### Aggregate output contract

Section 1 returns exactly one row with these columns:

| Column | Aggregate content |
| --- | --- |
| `evaluated_at` | Stable transaction timestamp |
| `inventory_scope` | Current aged inventory and aged-available status census; explicitly not buyer eligibility |
| `selection_prefilter_impact` | Before/after/removed counts and list-value cents for the global SQL prefilter |
| `live_facet_impact` | Before/after/removed static live-facet counts |
| `removed_by_generated_age_pricing_tier` | Counts and list-value cents by unchanged pricing tier |
| `historical_import_impact` | Before/after/removed import counts and list-value cents |
| `receipt_evidence` | Aggregate counts by linked receipt evidence class |
| `open_reservation_impact` | Actual open allocation and distinct order counts |
| `unreleased_package_impact` | Exact package/allocation/order membership counts |
| `disputed_188_leadcapture_cohort` | Separate disputed provenance cohort counts |
| `canonical_eligibility_omissions` | `null` canonical buyer count, omission bounds, and named runtime predicates |

No row identifier, event id, allocation id, package id, fingerprint, payload,
name, address, email, phone number, CSV content, or other consumer PII is
returned.

## 2. Superseded diagnostic: earlier-event evidence — do not execute

This older diagnostic is retained only to show what was reviewed. It is not
part of the authorization candidate. Earlier identity/source events do not
replace the linked receipt clock, and Section 1 already classifies the linked
event/timestamp evidence without returning row data.

The non-null foreign key and non-null `receivedAt` schema should make missing
evidence zero. The remaining flags identify rows where the linked receipt may
not be identity-wide earliest. They do not assert that two rows are the same
person; fingerprint matches are only ambiguity evidence.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

WITH evidence AS (
  SELECT
    e.id IS NULL AS linked_event_missing,
    e.id IS NOT NULL AND e."receivedAt" IS NULL AS linked_receipt_null,
    (
      e.id IS NOT NULL
      AND NULLIF(BTRIM(e."sourceLeadId"), '') IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM "SourceLeadEvent" earlier
        WHERE earlier."sourceProvider" = e."sourceProvider"
          AND earlier."sourceSystem" = e."sourceSystem"
          AND earlier."sourceLeadId" = e."sourceLeadId"
          AND earlier."receivedAt" < e."receivedAt"
      )
    ) AS earlier_same_source_identity_receipt,
    (
      i."phoneFingerprint" IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM "LeadInventoryItem" earlier_item
        JOIN "SourceLeadEvent" earlier_event
          ON earlier_event.id = earlier_item."sourceLeadEventId"
        WHERE earlier_item.id <> i.id
          AND earlier_item."phoneFingerprint" = i."phoneFingerprint"
          AND earlier_event."receivedAt" < e."receivedAt"
      )
    ) AS earlier_phone_fingerprint_linked_receipt,
    (
      i."emailFingerprint" IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM "LeadInventoryItem" earlier_item
        JOIN "SourceLeadEvent" earlier_event
          ON earlier_event.id = earlier_item."sourceLeadEventId"
        WHERE earlier_item.id <> i.id
          AND earlier_item."emailFingerprint" = i."emailFingerprint"
          AND earlier_event."receivedAt" < e."receivedAt"
      )
    ) AS earlier_email_fingerprint_linked_receipt
  FROM "LeadInventoryItem" i
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
)
SELECT
  COUNT(*)::bigint AS inventory_rows,
  COUNT(*) FILTER (WHERE linked_event_missing)::bigint AS linked_event_missing,
  COUNT(*) FILTER (WHERE linked_receipt_null)::bigint AS linked_receipt_null,
  COUNT(*) FILTER (
    WHERE earlier_same_source_identity_receipt
  )::bigint AS earlier_same_source_identity_receipt,
  COUNT(*) FILTER (
    WHERE earlier_phone_fingerprint_linked_receipt
  )::bigint AS earlier_phone_fingerprint_linked_receipt,
  COUNT(*) FILTER (
    WHERE earlier_email_fingerprint_linked_receipt
  )::bigint AS earlier_email_fingerprint_linked_receipt,
  COUNT(*) FILTER (
    WHERE earlier_same_source_identity_receipt
       OR earlier_phone_fingerprint_linked_receipt
       OR earlier_email_fingerprint_linked_receipt
  )::bigint AS any_earlier_receipt_ambiguity
FROM evidence;

ROLLBACK;
```

This is not a backfill candidate list and must not be converted into one
without separate approval. It cannot prove the identity-wide earliest receipt:
earlier unlinked events without a stable source identity or inventory
fingerprint remain outside the query.

## 3. Superseded reservation/package draft — do not execute

Section 1 replaces this draft with true open-allocation aggregates and exact
package allocation membership in the same statement.

The first result counts open allocation states. `review_required` is shown
separately by status; `shadow` is intentionally excluded because it is not a
reservation. It reports aged rows affected by the gate and missing inventory
links as a separate unknown-evidence class; non-aged allocations are out of
scope. The second result counts confirmed affected and unknown-evidence
undelivered export packages separately. No package or allocation identifier is
returned.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

WITH
params AS (
  SELECT CURRENT_TIMESTAMP - INTERVAL '60 days' AS linked_receipt_cutoff
),
classified AS (
  SELECT
    a.status,
    o.status AS order_status,
    a."leadInventoryItemId",
    a."leadOrderId",
    CASE
      WHEN i.id IS NULL THEN 'unknown_missing_inventory_link'
      WHEN i."inventoryClass" <> 'aged' THEN 'out_of_scope_non_aged'
      WHEN e.id IS NULL OR e."receivedAt" IS NULL
        THEN 'affected_aged_missing_linked_receipt'
      WHEN e."receivedAt" > p.linked_receipt_cutoff
        THEN 'affected_aged_under_60_days'
      ELSE 'aged_passes_linked_receipt_gate'
    END AS policy_assessment
  FROM "LeadAllocation" a
  JOIN "LeadOrder" o ON o.id = a."leadOrderId"
  LEFT JOIN "LeadInventoryItem" i ON i.id = a."leadInventoryItemId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  CROSS JOIN params p
  WHERE a.status IN ('reserved', 'delivering', 'committed', 'review_required')
)
SELECT
  status::text AS allocation_status,
  order_status::text AS order_status,
  policy_assessment,
  COUNT(*)::bigint AS allocation_count,
  COUNT(DISTINCT "leadInventoryItemId")::bigint AS inventory_count,
  COUNT(DISTINCT "leadOrderId")::bigint AS order_count
FROM classified
WHERE policy_assessment IN (
  'unknown_missing_inventory_link',
  'affected_aged_missing_linked_receipt',
  'affected_aged_under_60_days'
  )
GROUP BY status, order_status, policy_assessment
ORDER BY status, order_status, policy_assessment;

WITH
params AS (
  SELECT CURRENT_TIMESTAMP - INTERVAL '60 days' AS linked_receipt_cutoff
),
package_allocations AS (
  SELECT
    p.id AS package_id,
    o.status::text AS order_status,
    package_allocation_id.value IS NOT NULL AS has_allocation_reference,
    a.id AS allocation_id,
    (
      i."inventoryClass" = 'aged'
      AND e."receivedAt" > params.linked_receipt_cutoff
    ) AS confirmed_affected,
    (
      package_allocation_id.value IS NULL
      OR a.id IS NULL
      OR i.id IS NULL
      OR (
        i."inventoryClass" = 'aged'
        AND (e.id IS NULL OR e."receivedAt" IS NULL)
      )
    ) AS unknown_evidence
  FROM "LeadDeliveryExportPackage" p
  JOIN "LeadOrder" o ON o.id = p."leadOrderId"
  CROSS JOIN params
  LEFT JOIN LATERAL jsonb_array_elements_text(
    CASE
      WHEN jsonb_typeof(p."allocationIdsJson") = 'array'
        THEN p."allocationIdsJson"
      ELSE '[]'::jsonb
    END
  ) package_allocation_id ON TRUE
  LEFT JOIN "LeadAllocation" a ON a.id = package_allocation_id.value
  LEFT JOIN "LeadInventoryItem" i ON i.id = a."leadInventoryItemId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  WHERE p."spreadsheetDeliveredAt" IS NULL
),
package_rollup AS (
  SELECT
    package_id,
    order_status,
    COUNT(*) FILTER (WHERE has_allocation_reference)::bigint AS allocation_reference_count,
    COUNT(DISTINCT allocation_id)::bigint AS allocation_count,
    COUNT(*) FILTER (
      WHERE has_allocation_reference AND allocation_id IS NULL
    )::bigint AS unresolved_allocation_reference_count,
    COUNT(DISTINCT allocation_id) FILTER (
      WHERE confirmed_affected
    )::bigint AS confirmed_affected_allocation_count,
    BOOL_OR(confirmed_affected) AS confirmed_affected,
    BOOL_OR(unknown_evidence) AS unknown_evidence
  FROM package_allocations
  GROUP BY package_id, order_status
)
SELECT
  order_status,
  COUNT(*)::bigint AS unreleased_package_count,
  COUNT(*) FILTER (
    WHERE confirmed_affected
  )::bigint AS confirmed_affected_unreleased_package_count,
  COUNT(*) FILTER (
    WHERE unknown_evidence
  )::bigint AS packages_with_missing_allocation_evidence,
  COALESCE(SUM(allocation_count) FILTER (WHERE confirmed_affected), 0)::bigint
    AS allocations_in_confirmed_affected_packages,
  COALESCE(SUM(confirmed_affected_allocation_count), 0)::bigint
    AS confirmed_affected_allocations_in_unreleased_packages
FROM package_rollup
GROUP BY order_status
ORDER BY order_status;

ROLLBACK;
```

## 4. Superseded #188 standalone diagnostic — do not execute

Section 1 now returns this cohort separately in the same stable snapshot.

This query counts rows that #188's canonical provenance predicate permits:
`originClientAccountId` missing, event system not `csv_import`, and every
present provider is `leadcapture_io`. Because both provider columns are
non-null in the schema, this is the both-provider LeadCapture cohort.

The direct confirmed-signal split is not full reconciliation. The application
also evaluates ordered payload form ids, normalized payload parent URLs, and
hosted slugs, including fail-closed precedence when a stronger registered
identity is unconfirmed. Therefore neither side of the direct-signal split is
an estimate of what #188 buyer availability would accept or reject. The exact
count in this section is the canonical exception cohort itself.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

WITH
params AS (
  SELECT
    CURRENT_TIMESTAMP - INTERVAL '30 days' AS priced_age_cutoff,
    CURRENT_TIMESTAMP - INTERVAL '60 days' AS linked_receipt_cutoff
),
active_holds AS (
  SELECT DISTINCT a."leadInventoryItemId" AS item_id
  FROM "LeadAllocation" a
  WHERE a."leadInventoryItemId" IS NOT NULL
    AND a.status IN ('reserved', 'delivering', 'committed', 'review_required')
),
cohort AS (
  SELECT
    CASE
      WHEN EXISTS (
        SELECT 1
        FROM "SourceFunnel" sf
        WHERE sf.provider = 'leadcapture_io'
          AND sf."providerFunnelId" = NULLIF(BTRIM(e."sourceCampaignId"), '')
      ) THEN EXISTS (
        SELECT 1
        FROM "SourceFunnel" sf
        WHERE sf.provider = 'leadcapture_io'
          AND sf."providerFunnelId" = NULLIF(BTRIM(e."sourceCampaignId"), '')
          AND sf."associationStatus" = 'confirmed'
          AND sf."originClientAccountId" IS NOT NULL
      )
      ELSE EXISTS (
        SELECT 1
        FROM "SourceFunnel" sf
        WHERE sf.provider = 'leadcapture_io'
          AND sf."parentUrlKey" = NULLIF(BTRIM(e."sourceCampaignId"), '')
          AND sf."associationStatus" = 'confirmed'
          AND sf."originClientAccountId" IS NOT NULL
      )
    END AS direct_confirmed_source_campaign_match,
    (
      i.status = 'available'
      AND i."inventoryClass" = 'aged'
      AND lot.status = 'active'
      AND i."commerceExcludedAt" IS NULL
      AND i."generatedAt" <= p.priced_age_cutoff
      AND i."fulfillmentCount" < i."maxFulfillments"
      AND h.item_id IS NULL
      AND e."receivedAt" <= p.linked_receipt_cutoff
    ) AS after_60_day_static_supply
  FROM "LeadInventoryItem" i
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  LEFT JOIN active_holds h ON h.item_id = i.id
  CROSS JOIN params p
  WHERE i."originClientAccountId" IS NULL
    AND i."sourceProvider" = 'leadcapture_io'
    AND e."sourceProvider" = 'leadcapture_io'
    AND e."sourceSystem" <> 'csv_import'
)
SELECT
  COUNT(*)::bigint AS canonical_leadcapture_unstamped_cohort,
  COUNT(*) FILTER (
    WHERE direct_confirmed_source_campaign_match
  )::bigint AS direct_confirmed_source_campaign_signal,
  COUNT(*) FILTER (
    WHERE NOT direct_confirmed_source_campaign_match
  )::bigint AS without_direct_confirmed_source_campaign_signal,
  COUNT(*) FILTER (
    WHERE after_60_day_static_supply
  )::bigint AS canonical_cohort_in_after_60_day_static_supply,
  COUNT(*) FILTER (
    WHERE after_60_day_static_supply
      AND NOT direct_confirmed_source_campaign_match
  )::bigint AS static_supply_without_direct_confirmed_signal
FROM cohort;

ROLLBACK;
```

If Samuel requires an exact “buyer availability rejects after full
reconciliation” count, approve a bounded read-only application audit that calls
the existing canonical reconciliation service and emits only aggregate
counters. Do not approximate payload URL normalization in ad hoc SQL and do
not return payloads.

## 5. Query-plan review

These are plain plans only. They do not execute the queries and must remain
without `ANALYZE`. Plans can contain table/index names and estimates, but no
consumer rows. Capture the full output for review. Plans A/B use non-PII
representative constants (`vet_fex`, `TX`, `plan_review_buyer`); Samuel should
approve those constants and request additional high-volume niche/state cells
before execution if they are more representative. Plans C/D encode the current
default `v1` age-band CASE. Stop if the aggregate configuration check differs;
update and re-authorize the CASE before collecting plans.

```sql
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

SELECT jsonb_agg(
  jsonb_build_object(
    'key', "key",
    'minDaysInclusive', "minDaysInclusive",
    'maxDaysExclusive', "maxDaysExclusive",
    'sortOrder', "sortOrder"
  )
  ORDER BY "sortOrder"
) AS active_v1_age_bands
FROM "LeadAgeBandDefinition"
WHERE version = 'v1'
  AND active = TRUE
  AND "effectiveFrom" <= CURRENT_TIMESTAMP
  AND ("effectiveTo" IS NULL OR "effectiveTo" > CURRENT_TIMESTAMP);

-- A. Allocation selection: receipt join/filter plus FCFS keyset order.
EXPLAIN (COSTS, VERBOSE, SETTINGS, FORMAT TEXT)
SELECT i.id, i."generatedAt"
FROM "LeadInventoryItem" i
JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
WHERE i.status = 'available'
  AND i."inventoryClass" = 'aged'
  AND i."commerceExcludedAt" IS NULL
  AND LOWER(i."nicheKey") IN ('vet', 'veteran', 'vet_fex', 'n_vet', 'n_veteran')
  AND i."normalizedState" = 'TX'
  AND i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '90 days'
  AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '30 days'
  AND lot.status = 'active'
  AND e."receivedAt" <= CURRENT_TIMESTAMP - INTERVAL '60 days'
  AND COALESCE(e."sourceRouteKey", '') <> 'company_sheets_internal_pilot'
  AND COALESCE(e."enrichmentMetadataJson"->>'recordClass', '')
    <> 'company_sheets_internal_pilot'
  AND COALESCE(e."enrichmentMetadataJson"->>'intake', '')
    <> 'company_sheets_internal_pilot'
ORDER BY i."generatedAt" ASC, i.id ASC
LIMIT 250;

-- A2. Allocation selection continuation page: same representative bucket
-- with the production (generatedAt, id) keyset cursor shape.
EXPLAIN (COSTS, VERBOSE, SETTINGS, FORMAT TEXT)
SELECT i.id, i."generatedAt"
FROM "LeadInventoryItem" i
JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
WHERE i.status = 'available'
  AND i."inventoryClass" = 'aged'
  AND i."commerceExcludedAt" IS NULL
  AND LOWER(i."nicheKey") IN ('vet', 'veteran', 'vet_fex', 'n_vet', 'n_veteran')
  AND i."normalizedState" = 'TX'
  AND i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '90 days'
  AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '30 days'
  AND lot.status = 'active'
  AND e."receivedAt" <= CURRENT_TIMESTAMP - INTERVAL '60 days'
  AND COALESCE(e."sourceRouteKey", '') <> 'company_sheets_internal_pilot'
  AND COALESCE(e."enrichmentMetadataJson"->>'recordClass', '')
    <> 'company_sheets_internal_pilot'
  AND COALESCE(e."enrichmentMetadataJson"->>'intake', '')
    <> 'company_sheets_internal_pilot'
  AND (
    i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '60 days'
    OR (
      i."generatedAt" = CURRENT_TIMESTAMP - INTERVAL '60 days'
      AND i.id > 'plan_cursor_item'
    )
  )
ORDER BY i."generatedAt" ASC, i.id ASC
LIMIT 250;

-- B. Buyer availability: countable pool with no open allocation.
EXPLAIN (COSTS, VERBOSE, SETTINGS, FORMAT TEXT)
SELECT COUNT(*)
FROM "LeadInventoryItem" i
JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
WHERE i.status = 'available'
  AND i."inventoryClass" = 'aged'
  AND i."commerceExcludedAt" IS NULL
  AND LOWER(i."nicheKey") IN ('vet', 'veteran', 'vet_fex', 'n_vet', 'n_veteran')
  AND i."normalizedState" = 'TX'
  AND (
    (
      i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '90 days'
      AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '30 days'
    )
    OR (
      i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '180 days'
      AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '90 days'
    )
    OR (
      i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '270 days'
      AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '180 days'
    )
    OR (
      i."generatedAt" > CURRENT_TIMESTAMP - INTERVAL '365 days'
      AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '270 days'
    )
    OR i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '365 days'
  )
  AND lot.status = 'active'
  AND e."receivedAt" <= CURRENT_TIMESTAMP - INTERVAL '60 days'
  AND COALESCE(e."sourceRouteKey", '') <> 'company_sheets_internal_pilot'
  AND COALESCE(e."enrichmentMetadataJson"->>'recordClass', '')
    <> 'company_sheets_internal_pilot'
  AND COALESCE(e."enrichmentMetadataJson"->>'intake', '')
    <> 'company_sheets_internal_pilot'
  AND (
    i."originClientAccountId" IS NULL
    OR i."originClientAccountId" <> 'plan_review_buyer'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "LeadAllocation" a
    WHERE a."leadInventoryItemId" = i.id
      AND a.status IN (
        'shadow', 'reserved', 'delivering', 'committed', 'review_required'
      )
  );

-- C. Live facets: affected joins, active-hold reduction, receipt filter, grouping.
EXPLAIN (COSTS, VERBOSE, SETTINGS, FORMAT TEXT)
WITH active_holds AS (
  SELECT DISTINCT a."leadInventoryItemId" AS item_id
  FROM "LeadAllocation" a
  WHERE a."leadInventoryItemId" IS NOT NULL
    AND a.status IN ('reserved', 'delivering', 'committed', 'review_required')
),
base AS (
  SELECT
    i."normalizedState" AS state,
    i.status,
    i."quarantineReason",
    i."withdrawnAt",
    i."expiredAt",
    i."commerceExcludedAt",
    i."generatedAt",
    e."receivedAt" AS linked_receipt_at,
    i."fulfillmentCount",
    i."maxFulfillments",
    lot.status AS lot_status,
    FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - i."generatedAt")) / 86400)::int
      AS age_days,
    COALESCE(p."proofStatus"::text, 'UNREVIEWED') AS proof_status,
    COALESCE(v."verificationStatus"::text, 'UNCHECKED') AS verification_status,
    COALESCE(v."duplicateStatus"::text, 'UNCHECKED') AS duplicate_status,
    LOWER(BTRIM(COALESCE(
      NULLIF(e."enrichmentMetadataJson"->>'sourceLane', ''),
      CONCAT(e."sourceProvider"::text, '_', e."sourceSystem"::text)
    ))) AS proof_lane,
    h.item_id IS NOT NULL AS has_hold
  FROM "LeadInventoryItem" i
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  LEFT JOIN "LeadProof" p ON p."leadUid" = e."sourceLeadUid"
  LEFT JOIN "LeadVerificationResult" v ON v."leadUid" = e."sourceLeadUid"
  LEFT JOIN active_holds h ON h.item_id = i.id
  WHERE i."normalizedState" IS NOT NULL
    AND BTRIM(i."normalizedState") <> ''
),
classified AS (
  SELECT
    state,
    CASE
      WHEN age_days >= 0 AND age_days < 8 THEN 'FRESH_0_7'
      WHEN age_days >= 8 AND age_days < 31 THEN 'RECENT_8_30'
      WHEN age_days >= 31 AND age_days < 61 THEN 'AGED_31_60'
      WHEN age_days >= 61 AND age_days < 91 THEN 'AGED_61_90'
      WHEN age_days >= 91 AND age_days < 181 THEN 'AGED_91_180'
      WHEN age_days >= 181 AND age_days < 366 THEN 'AGED_181_365'
      WHEN age_days >= 366 THEN 'AGED_366_PLUS'
      ELSE NULL
    END AS age_band_key,
    has_hold,
    (
      NOT has_hold
      AND lot_status = 'active'
      AND status = 'available'
      AND "commerceExcludedAt" IS NULL
      AND "quarantineReason" IS NULL
      AND "withdrawnAt" IS NULL
      AND ("expiredAt" IS NULL OR "expiredAt" > CURRENT_TIMESTAMP)
      AND "generatedAt" <= CURRENT_TIMESTAMP + INTERVAL '5 minutes'
      AND linked_receipt_at <= CURRENT_TIMESTAMP - INTERVAL '60 days'
      AND "fulfillmentCount" < "maxFulfillments"
      AND proof_status NOT IN ('REJECTED', 'PROOF_MISSING')
      AND (
        proof_status = 'PROOF_ATTACHED'
        OR proof_lane NOT IN ('leadcapture_io', 'leadconduit_facebook')
      )
      AND verification_status = 'PASSED'
      AND duplicate_status = 'UNIQUE'
    ) AS is_available
  FROM base
)
SELECT
  state,
  age_band_key,
  COUNT(*)::bigint AS total,
  COUNT(*) FILTER (WHERE has_hold)::bigint AS reserved,
  COUNT(*) FILTER (WHERE is_available)::bigint AS available,
  COUNT(*) FILTER (WHERE NOT has_hold AND NOT is_available)::bigint AS blocked
FROM classified
WHERE age_band_key IS NOT NULL
GROUP BY state, age_band_key;

-- D. Facet snapshot source SELECT only. The production INSERT is deliberately
-- removed; this reviews the full snapshot grouping without any write.
EXPLAIN (COSTS, VERBOSE, SETTINGS, FORMAT TEXT)
WITH active_holds AS (
  SELECT DISTINCT a."leadInventoryItemId" AS item_id
  FROM "LeadAllocation" a
  WHERE a."leadInventoryItemId" IS NOT NULL
    AND a.status IN ('reserved', 'delivering', 'committed', 'review_required')
),
base AS (
  SELECT
    i."normalizedState" AS state,
    i."nicheKey" AS niche_key,
    COALESCE(i."productType", '') AS product_type,
    i."inventoryClass"::text AS inventory_class,
    i."sourceLane" AS source_lane,
    i."inventoryLotId" AS lot_id,
    i.status::text AS item_status,
    i.status,
    i."quarantineReason",
    i."withdrawnAt",
    i."expiredAt",
    i."commerceExcludedAt",
    i."generatedAt",
    e."receivedAt" AS linked_receipt_at,
    i."fulfillmentCount",
    i."maxFulfillments",
    lot.status AS lot_status,
    FLOOR(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - i."generatedAt")) / 86400)::int
      AS age_days,
    COALESCE(p."proofStatus"::text, 'UNREVIEWED') AS proof_status,
    COALESCE(v."verificationStatus"::text, 'UNCHECKED') AS verification_status,
    COALESCE(v."duplicateStatus"::text, 'UNCHECKED') AS duplicate_status,
    LOWER(BTRIM(i."sourceLane")) AS proof_lane,
    h.item_id IS NOT NULL AS has_hold
  FROM "LeadInventoryItem" i
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  LEFT JOIN "LeadProof" p ON p."leadUid" = e."sourceLeadUid"
  LEFT JOIN "LeadVerificationResult" v ON v."leadUid" = e."sourceLeadUid"
  LEFT JOIN active_holds h ON h.item_id = i.id
  WHERE i."normalizedState" IS NOT NULL
    AND BTRIM(i."normalizedState") <> ''
),
classified AS (
  SELECT
    state,
    niche_key,
    product_type,
    inventory_class,
    source_lane,
    lot_id,
    item_status,
    CASE
      WHEN age_days >= 0 AND age_days < 8 THEN 'FRESH_0_7'
      WHEN age_days >= 8 AND age_days < 31 THEN 'RECENT_8_30'
      WHEN age_days >= 31 AND age_days < 61 THEN 'AGED_31_60'
      WHEN age_days >= 61 AND age_days < 91 THEN 'AGED_61_90'
      WHEN age_days >= 91 AND age_days < 181 THEN 'AGED_91_180'
      WHEN age_days >= 181 AND age_days < 366 THEN 'AGED_181_365'
      WHEN age_days >= 366 THEN 'AGED_366_PLUS'
      ELSE NULL
    END AS age_band_key,
    has_hold,
    (
      NOT has_hold
      AND lot_status = 'active'
      AND status = 'available'
      AND "commerceExcludedAt" IS NULL
      AND "quarantineReason" IS NULL
      AND "withdrawnAt" IS NULL
      AND ("expiredAt" IS NULL OR "expiredAt" > CURRENT_TIMESTAMP)
      AND "generatedAt" <= CURRENT_TIMESTAMP + INTERVAL '5 minutes'
      AND linked_receipt_at <= CURRENT_TIMESTAMP - INTERVAL '60 days'
      AND "fulfillmentCount" < "maxFulfillments"
      AND proof_status NOT IN ('REJECTED', 'PROOF_MISSING')
      AND (
        proof_status = 'PROOF_ATTACHED'
        OR proof_lane NOT IN ('leadcapture_io', 'leadconduit_facebook')
      )
      AND verification_status = 'PASSED'
      AND duplicate_status = 'UNIQUE'
    ) AS is_available
  FROM base
)
SELECT
  niche_key,
  product_type,
  inventory_class,
  source_lane,
  lot_id,
  item_status,
  state,
  age_band_key,
  COUNT(*)::int AS total,
  COUNT(*) FILTER (WHERE has_hold)::int AS reserved,
  COUNT(*) FILTER (WHERE is_available)::int AS available,
  COUNT(*) FILTER (WHERE NOT has_hold AND NOT is_available)::int AS blocked
FROM classified
WHERE age_band_key IS NOT NULL
GROUP BY
  niche_key,
  product_type,
  inventory_class,
  source_lane,
  lot_id,
  item_status,
  state,
  age_band_key;

-- E. Operator overview aged-available count.
EXPLAIN (COSTS, VERBOSE, SETTINGS, FORMAT TEXT)
SELECT COUNT(*)
FROM "LeadInventoryItem" i
JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
WHERE i.status = 'available'
  AND i."commerceExcludedAt" IS NULL
  AND i."generatedAt" <= CURRENT_TIMESTAMP - INTERVAL '30 days'
  AND e."receivedAt" <= CURRENT_TIMESTAMP - INTERVAL '60 days';

ROLLBACK;
```

### Plan acceptance checklist

Review rather than automatically accept:

- estimated rows and total cost at the `LeadInventoryItem` /
  `SourceLeadEvent` join;
- use of the unique/indexed `LeadInventoryItem.sourceLeadEventId` and indexed
  `SourceLeadEvent.receivedAt`;
- whether status/generated-age filters use indexes or cause a large sequential
  scan;
- whether the open-allocation anti-join uses
  `LeadAllocation.leadInventoryItemId`;
- sort cost for selection's `generatedAt, id` keyset order;
- hash/sort spill risk for live facets and snapshot grouping;
- estimate quality (large estimate/actual evidence is unavailable because
  `ANALYZE` is prohibited here); and
- whether a new composite/partial index would be justified. Any index or
  migration is a separate proposal and is not authorized by this pack.

## Local validation evidence

The corrected Section 1 statement was revalidated after the master refresh
against the isolated localhost `sa360_test` database:

1. against the real migrated schema, inside `REPEATABLE READ READ ONLY`, to
   prove table/column/type compatibility; and
2. against session-local temporary tables containing synthetic boundary and
   relationship fixtures. PostgreSQL does not permit temporary-table DDL
   inside a read-only transaction, so fixture setup occurred before the
   read-only transaction; the impact statement itself ran inside
   `REPEATABLE READ READ ONLY`. No persistent table was changed.

Synthetic fixtures covered 59 days, exact 60 days, 61 days, a null linked
timestamp, a missing linked event, an implausibly future linked timestamp,
historical CSV import, proof failure, an open reservation, exact unreleased
package membership, a delivered package excluded from the unreleased count,
duplicate allocation ids inside package JSON, and the disputed #188
LeadCapture cohort.

Observed deterministic aggregates:

| Metric | Local fixture result |
| --- | ---: |
| Current aged inventory / aged available | 13 / 9 |
| SQL selection prefilter before / after | 9 / 3 |
| Removed by linked-receipt gate | 6 |
| Removed estimated list value | 2,100 cents |
| Removed `COMMERCE_3_6_MO` | 5 rows / 2,000 cents |
| Removed `COMMERCE_12_MO_PLUS` | 1 row / 100 cents |
| Live-facet static before / after | 7 / 2 |
| Historical imports before / after | 1 / 0 |
| Missing linked event / missing timestamp / future ambiguity | 1 / 1 / 1 |
| Affected open allocations / orders | 1 / 1 |
| Unreleased packages / exact allocations | 2 / 2 |
| Affected unreleased packages / exact allocations | 1 / 1 |
| Disputed #188 cohort before / after | 1 / 0 |

The 59-day fixture failed, while exact-60-day and 61-day fixtures passed.
Repeated allocation ids in one package produced one exact allocation count.
The estimated 2,100 cents is inventory list value only; it is not evidence of
2,100 cents in revenue loss.

Local plain `EXPLAIN` checks, all without `ANALYZE`, produced these tiny-local
total costs:

| Path | Local total cost |
| --- | ---: |
| Selection | 78.22 |
| Buyer availability | 82.08 |
| Live facets | 290.17 |
| Facet snapshot grouping | 95.58 |
| Overview count | 73.53 |

These numbers are not production estimates: the local planner saw only about
46 inventory rows and 57 source events. They prove query shape, not production
latency.

## Estimated production query cost and stop conditions

Without replica statistics, wall-clock cost cannot be estimated honestly.
From code and schema:

- Section 1 is an aggregate full-corpus audit, approximately
  `O(inventory + allocations + package-memberships)`. It scans inventory once,
  joins the linked event/lot/proof/verification tables on unique or indexed
  keys, reduces active allocations once, and expands only unreleased package
  membership. It has no per-row correlated identity-history lookup and emits
  one aggregate row.
- Selection and buyer-availability plans are bounded to one requested
  niche/state/bucket in production, but `LOWER(nicheKey)` has no matching
  functional composite index. The planner may still choose a broad inventory
  scan.
- Live facets and facet snapshots are intentionally full-population
  aggregates. They have the highest sort/hash and spill risk.
- Existing indexes cover `SourceLeadEvent.receivedAt`,
  unique `LeadInventoryItem.sourceLeadEventId`, item status/generatedAt, and
  allocation item id separately. There is no reviewed composite index that
  proves the full filter/order can be index-only.

The first authorization should therefore cover **preflight and plain plans
only**. Stop before Section 1 if any plan:

- estimates a scan that Samuel's DBA considers unsafe for the replica;
- predicts a hash/sort spill outside the approved memory budget;
- cannot finish planning inside 15 seconds;
- shows replica lag or recovery conflict risk; or
- requires a timeout above the approved 30 seconds.

Any index or migration is a new proposal. This pack does not authorize it.

## Authorization record

Samuel authorized the corrected aggregate-only assessment on December 1, 2026,
conditional on the existing validation, read-only replica/role preflight, and
the timeouts below:

> Sections 0 and 5 are authorized on the named read-only production replica
> using the named minimum-privilege read-only role and operator, with a
> 15-second statement timeout and plain `EXPLAIN` only. If replica preflight,
> plan stop conditions, and existing validation pass, one execution of
> Section 1 is authorized exactly as written, with its 30-second statement
> timeout, 2-second lock timeout, 45-second idle-in-transaction timeout,
> aggregate-only output, and mandatory `ROLLBACK`.

The approved Section 1 result will answer:

1. current aged inventory count and current aged-available status count;
2. global SQL selection-prefilter eligible count before and after the new
   linked-receipt rule, plus the excluded count;
3. live-facet static availability before and after the rule;
4. excluded inventory by the existing generated-age pricing tier;
5. estimated excluded inventory **list value**, explicitly not booked or
   realized revenue loss;
6. missing/null/implausibly-future linked receipt evidence and historical
   import impact;
7. actual affected open allocation and distinct order counts;
8. exact affected unreleased package/allocation/order membership;
9. the disputed #188 LeadCapture cohort, separately; and
10. the count left for canonical buyer-context classification and the
    predicates omitted from nationwide SQL.

The status census, selection prefilter, and live-facet aggregates are labeled
as such. They are not represented as a canonical buyer-specific eligible
count. A canonical buyer result requires a buyer/request cell; this pack
returns `canonical_buyer_eligible_count: null` rather than inventing one.

## Approval-ready execution sequence

The sequence is authorized but blocked: this environment exposes only local
`127.0.0.1` development/test databases and has no production replica endpoint
or approved minimum-privilege read-only role. Nothing in this sequence has
been executed against production.

1. Samuel names the read replica, read-only role, operator, result-retention
   location, and approved representative niche/state/buyer plan constants.
2. Operator runs Section 0 only and records aggregate safety output. Stop if
   read-only/recovery conditions do not match the approval.
3. Operator runs Section 5 plain `EXPLAIN` statements only, without `ANALYZE`.
4. Operator reviews planner row estimates, costs, scan types, sort/hash risk,
   and replica health against the documented stop conditions. Stop if any
   condition fails.
5. If every condition passes, operator runs the already-authorized Section 1
   exactly as written inside its read-only transaction and 30-second statement
   timeout.
6. Operator retains only the single aggregate result and approved plan text.
   Do not retain row ids or payloads; the query returns none.
7. Operator confirms `ROLLBACK` and reports timeout/cancellation as an
   incomplete audit, not zero impact.
8. No reservation, package, price, timestamp, cache, migration, merge, or
   deployment action follows automatically from the result.

## Required output for Samuel

Return only:

1. the preflight safety result;
2. the single aggregate result row from Section 1; do not execute superseded
   Sections 2–4;
3. the active-v1-age-band aggregate check and all six plain `EXPLAIN` outputs
   (five paths, with first-page and continuation-page selection plans);
4. timeout/cancellation messages, if any; and
5. replica type, PostgreSQL version, and execution timestamp.

Do not return consumer payloads, names, email addresses, phone numbers,
fingerprints, event/inventory/allocation/package identifiers, CSV content, or
row-level samples.

## 6. Optimized query pack — replaces Section 1 after two production timeouts

R01 reached production through the existing `sa360-api` console and ran the
Section 1 statement twice. Both attempts hit the approved 30-second
`statement_timeout`. Production stayed healthy, nothing was written, and no
aggregate was returned. Section 1 above is retained for history; **execute
`aged-inventory-replica-impact-optimized.sql` instead.**

Metric definitions are unchanged. Every predicate, threshold, tier boundary,
price, label, and output key is carried over verbatim. What changed is which
rows each metric is computed over and how many times the corpus is traversed.

### 6.1 Why Section 1 could not finish

Section 1 builds one `classified` CTE over **every** inventory row, joined to
five other tables with roughly thirty computed columns, and then references that
CTE eight times. PostgreSQL materializes a CTE referenced more than once, so the
whole corpus is written to a work area with all thirty columns and read back
repeatedly. At the default 4 MB `work_mem` that spills.

Four problems compound:

1. **No filter pushdown.** `is_selection_prefilter_before` already requires
   `inventoryClass = 'aged' AND status = 'available'`, so almost every metric is
   scoped to a small slice of the table. Section 1 computes it as a boolean
   *column* over the full table instead of a WHERE clause, so the planner cannot
   use `LeadInventoryItem(inventoryClass, status)` and scans everything.
2. **`LeadProof` and `LeadVerificationResult` are joined for every inventory
   row** even though they feed only `live_facet_impact`. The plan shows
   parallel sequential scans of both. Their `leadUid` columns are unique, so
   these should be index lookups for the few rows that need them.
3. **`active_holds` reduces the entire allocation table up front.** A
   `SELECT DISTINCT` plus a hash aggregate over every held allocation, then a
   LEFT JOIN, where the metric only asks whether *a* hold exists.
4. **The package-membership join multiplies against the full corpus.** The plan
   estimates a **266-million-row** hash join between the expanded package
   membership and `classified`, plus a 20.5-million-row incremental sort. This
   is the single largest contributor.

Measured planner cost of the whole statement at a 4-million-row fixture:
**239,678,138** across **143 plan nodes**.

### 6.2 What each metric actually needs

Mapping every metric to its minimal row scope is what makes the work bounded.
Only two metric families are defined over rows outside aged-and-available
inventory, and they are isolated into their own blocks.

| Metric block | Minimal scope | Tables | Seeded by |
| --- | --- | ---: | --- |
| Q1 `inventory_scope` | aged, any status | 2 | `LeadInventoryItem(inventoryClass, status)` |
| Q2 `open_reservation_impact` | open allocations | 4 | `LeadAllocation.status`, then primary keys |
| Q3 `unreleased_package_impact` | undelivered packages | 5 | `LeadDeliveryExportPackage(spreadsheetDeliveredAt)` |
| Q4 prefilter, tiers, imports, omissions | aged **and** available | 3 | `LeadInventoryItem(inventoryClass, status)` |
| Q5 `live_facet_impact` | aged **and** available | 6 | same, with proof/verification by unique `leadUid` |
| Q6 `disputed_188_leadcapture_cohort` | all classes | 3 | `LeadInventoryItem(originClientAccountId)` |
| Q7 `receipt_evidence` | all classes | 3 | unavoidable whole-corpus scan |

No new index is required and none was added. Q6 relies on a btree serving
`originClientAccountId IS NULL`, which PostgreSQL supports because it indexes
nulls.

### 6.3 Why the rewrite is result-identical

Three transformations do the work, and each is equivalence-preserving rather
than approximate:

- **A computed boolean column becomes a WHERE clause.** `COUNT(*) FILTER
  (WHERE expr)` and `WHERE expr` both discard rows where `expr` is false *and*
  rows where it is null, so moving an AND-chain of predicates from a projected
  column into WHERE cannot change a count. This is what allows the index seek.
- **The hold reduction becomes `NOT EXISTS`.** `has_active_hold` was
  `h.item_id IS NOT NULL` against a pre-reduced DISTINCT set, which is never
  null, so `NOT has_active_hold` and `NOT EXISTS (...)` agree on every row.
  `NOT EXISTS` also stops at the first matching allocation.
- **A redundant `SELECT DISTINCT` is dropped.** Every package metric is already
  a `COUNT(DISTINCT ...)`, so deduplicating membership rows beforehand cannot
  change a result. This removed roughly 2.2 million units of planner cost and is
  the largest single saving in Q3. The fixture that repeats one allocation id
  inside a package still yields an exact membership count of one.

The `LEFT JOIN` to `SourceLeadEvent` is deliberately kept even though
`LeadInventoryItem.sourceLeadEventId` is `NOT NULL` and unique, which makes it
provably an inner join in production and makes the `missing_linked_event`
receipt class unreachable there. Converting it would be faster to plan but would
silently change that metric's definition, so it stays.

### 6.4 Validation

`scripts/validate-aged-inventory-query-pack.py` runs **both** implementations
against identical fixtures and compares all ten metric blocks key by key. The
fixtures are throwaway schemas in the local `sa360_test` database whose tables
are created with `CREATE TABLE ... WITH NO DATA` from the real public tables, so
column types match while constraints are absent and production-unreachable cases
stay representable. **Index definitions are copied from the real tables,** so
neither implementation sees an index production lacks. Nothing outside the
fixture schemas is written, and both schemas are dropped afterwards.

Scenario A covers the same thirteen boundary cases the Section 1 validation
used: 59 days fails the gate while exactly 60 and 61 pass, a null receipt, an
inventory row whose linked event does not exist, an implausibly future receipt,
a historical CSV import, a rejected proof, a failed verification, exhausted
fulfillment capacity, an open reservation, exact unreleased package membership,
a delivered package excluded from the unreleased count, repeated allocation ids
inside one package, a non-array JSON membership value, and the disputed #188
LeadCapture cohort.

Nine of the Section 1 fixture numbers reproduce exactly, which is the evidence
that no definition moved:

| Metric | Section 1 | Optimized pack |
| --- | ---: | ---: |
| Selection prefilter before / after | 9 / 3 | 9 / 3 |
| Removed by linked-receipt gate | 6 | 6 |
| Removed estimated list value | 2,100 cents | 2,100 cents |
| Removed `COMMERCE_3_6_MO` | 5 rows / 2,000 cents | 5 rows / 2,000 cents |
| Removed `COMMERCE_12_MO_PLUS` | 1 row / 100 cents | 1 row / 100 cents |
| Historical imports before / after | 1 / 0 | 1 / 0 |
| Missing event / missing timestamp / future | 1 / 1 / 1 | 1 / 1 / 1 |
| Unreleased packages / exact allocations | 2 / 2 | 2 / 2 |
| Affected unreleased packages / allocations | 1 / 1 | 1 / 1 |

Scenario B is randomized at volume. Both implementations agreed on all ten
metric blocks at every size tested.

| Inventory rows | Original, one statement | Pack total | Pack slowest block |
| ---: | ---: | ---: | ---: |
| 18 (boundary) | 0.04 s | 0.23 s | 0.04 s |
| 5,000 | 0.59 s | 0.36 s | 0.13 s |
| 300,000 | 4.04 s | 1.61 s | 0.48 s |
| 1,500,000 | 11.42 s | 7.09 s | 2.03 s |
| **4,000,000** | **40.08 s — exceeds the 30 s limit** | 20.35 s | **5.92 s** |

The 4-million-row row is the reproduction of the production failure: the
original exceeds the approved timeout on the same data where the pack's slowest
block finishes in under six seconds, leaving roughly five times headroom. The
pack total is larger than the slowest block because the blocks run in sequence,
but the 30-second limit applies per statement, which is what the split changes.

Planner cost at the 4-million-row fixture:

| Statement | Total cost | Nodes |
| --- | ---: | ---: |
| Original, single statement | 239,678,138 | 143 |
| Q1 inventory scope | 129,378 | 13 |
| Q2 open reservations | 208,012 | 21 |
| Q3 unreleased packages | 5,506,288 | 28 |
| Q4 prefilter / tiers / imports | 157,576 | 33 |
| Q5 live facet | 165,540 | 28 |
| Q6 disputed #188 | 150,517 | 19 |
| Q7 receipt provenance census | 1,246,730 | 23 |
| **Pack, sum of blocks** | **7,564,042** | — |
| **Pack, worst single block** | **5,506,288** | — |

That is a 31.7x reduction in total cost and a 43.5x reduction against the
worst single statement the replica has to plan.

Two caveats on these numbers. The fixture's JSON columns are empty while
production payloads are not, so the original's full scans of `SourceLeadEvent`
cost more in production than here and the real crossover volume is below four
million rows. And the fixture has 205,000 undelivered export packages, which is
far more than production should ever hold, so Q3's cost is pessimistic.

### 6.5 Execution instructions for the operator

1. Run `aged-inventory-replica-preflight.sql`. **Stop** if
   `transaction_read_only` is not `on`, or if `pg_is_in_recovery` is not `true`
   unless Samuel separately approved a non-recovery replica.
2. Record the `evaluated_at` the preflight returned and replace the
   `REPLACE_WITH_PREFLIGHT_EVALUATED_AT` placeholder at the top of
   `aged-inventory-replica-impact-optimized.sql` with it. This matters: the
   combined statement evaluated every metric at one `CURRENT_TIMESTAMP`, whereas
   these blocks run minutes apart, so an unpinned boundary makes the 60-day
   cutoff drift between blocks and the totals stop reconciling.
3. Run `psql "$REPLICA_URL" -f docs/validation/aged-inventory-replica-impact-optimized.sql`.
   Each block opens its own `REPEATABLE READ READ ONLY` transaction, sets
   `statement_timeout = '30s'`, `lock_timeout = '2s'` and
   `idle_in_transaction_session_timeout = '45s'`, and ends in `ROLLBACK`.
4. Blocks are ordered cheapest first and are independent. A block that exceeds
   30 seconds aborts only itself; the rest still return. Any single block can be
   run alone once the `\set` on line 1 has been applied.
5. **Do not raise the timeout.** If Q7 alone times out, report the other six
   blocks and record the receipt provenance census as not obtained. It is the
   only block defined over the whole corpus and the only one that cannot be
   bounded without changing its definition.
6. Retain only the aggregate rows. Every block emits a single `metric_block`
   label and one `jsonb` value; none selects a consumer identifier, name, email,
   phone, address, payload, or fingerprint value. The fingerprint metric counts
   nulls and emits no fingerprint.
7. Report a timeout or cancellation as an **incomplete assessment, not zero
   impact**.
8. Nothing follows automatically from the result. No reservation, package,
   price, timestamp, cache, migration, merge, or deployment action is authorized
   by it.

### 6.6 Reading the output

`selection_prefilter_impact` and `live_facet_impact` keep their original
labels and remain **selection prefilters, not canonical buyer eligibility**.
`canonical_eligibility_omissions.canonical_buyer_eligible_count` is still
deliberately `NULL`, and the predicate list it carries names what the runtime
buyer classifier still applies on top. `inventory_scope` remains a status
census. `removed_estimated_list_value_cents` is inventory list value only and is
not evidence of revenue loss.
