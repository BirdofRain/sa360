-- SA360 aged-inventory 60-day impact assessment — optimized query pack.
--
-- Replaces the single combined statement in aged-inventory-replica-impact.sql,
-- which timed out twice at the approved 30-second limit. Metric definitions are
-- unchanged; only the execution shape changed. See
-- aged-inventory-replica-query-pack.md section 6 for the equivalence argument
-- and the validation evidence.
--
-- HOW TO RUN
--   1. Run aged-inventory-replica-preflight.sql first. Stop if
--      transaction_read_only is not 'on'.
--   2. Replace the evaluated_at literal below with the evaluated_at that the
--      preflight returned, so every block shares one boundary. The combined
--      statement evaluated all metrics at a single CURRENT_TIMESTAMP; these
--      blocks run minutes apart, so the boundary must be pinned explicitly or
--      the 60-day cutoff drifts between blocks and the numbers stop
--      reconciling.
--   3. Run with:  psql "$REPLICA_URL" -f this-file.sql
--      Each block is its own REPEATABLE READ READ ONLY transaction with its own
--      30-second statement_timeout, so a block that exceeds the limit aborts
--      only itself and the remaining blocks still produce results.
--   4. Any single block may also be run on its own, provided the \set below is
--      run first.
--
-- Blocks are ordered cheapest first, so an operator who must stop early still
-- has the highest-priority numbers.
--
-- Output is aggregate-only. No block selects a consumer identifier, name,
-- email, phone, address, or fingerprint value; the fingerprint metrics count
-- nulls and never emit a fingerprint.

\set evaluated_at 'REPLACE_WITH_PREFLIGHT_EVALUATED_AT'

\echo ''
\echo '=== Q1 inventory scope census (status census only; not buyer eligibility) ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: aged rows only. Seeded by LeadInventoryItem(inventoryClass, status).
-- The combined statement derived these two counts from a full-table scan of
-- every inventory class joined to five other tables.
SELECT
  'inventory_scope' AS metric_block,
  jsonb_build_object(
    'current_aged_inventory_count', COUNT(*),
    'current_aged_available_count',
      COUNT(*) FILTER (WHERE i.status::text = 'available'),
    'label', 'status census only; not canonical buyer eligibility'
  ) AS value
FROM "LeadInventoryItem" i
JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
WHERE i."inventoryClass"::text = 'aged'
UNION ALL
-- Recorded so the report states which instant every block was evaluated at.
-- The combined statement returned this as its own evaluated_at column.
SELECT
  'evaluated_at' AS metric_block,
  to_jsonb(:'evaluated_at'::timestamptz) AS value;

ROLLBACK;

\echo ''
\echo '=== Q2 open reservation impact ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: seeded from LeadAllocation by status, then one primary-key lookup per
-- allocation. The combined statement joined every open allocation against a
-- materialized classification of the whole inventory table.
WITH params AS (
  SELECT
    :'evaluated_at'::timestamptz AS evaluated_at,
    :'evaluated_at'::timestamptz - INTERVAL '60 days' AS linked_receipt_cutoff,
    :'evaluated_at'::timestamptz + INTERVAL '5 minutes' AS receipt_future_tolerance
),
open_reservations AS (
  SELECT
    a.id AS allocation_id,
    a."leadOrderId" AS order_id,
    CASE
      WHEN e.id IS NULL THEN false
      WHEN e."receivedAt" IS NULL THEN false
      WHEN e."receivedAt" > prm.receipt_future_tolerance THEN false
      ELSE e."receivedAt" <= prm.linked_receipt_cutoff
    END AS passes_linked_receipt_gate
  FROM "LeadAllocation" a
  JOIN "LeadInventoryItem" i ON i.id = a."leadInventoryItemId"
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  CROSS JOIN params prm
  WHERE a.status IN ('reserved', 'delivering', 'review_required')
)
SELECT
  'open_reservation_impact' AS metric_block,
  jsonb_build_object(
    'open_allocation_count', COUNT(*),
    'affected_open_allocation_count',
      COUNT(*) FILTER (WHERE NOT passes_linked_receipt_gate),
    'affected_open_order_count',
      COUNT(DISTINCT order_id) FILTER (WHERE NOT passes_linked_receipt_gate)
  ) AS value
FROM open_reservations;

ROLLBACK;

\echo ''
\echo '=== Q3 unreleased package impact ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: seeded from LeadDeliveryExportPackage(spreadsheetDeliveredAt) IS NULL,
-- then the JSON membership expansion, then primary-key lookups. The combined
-- statement expanded the same membership but joined it to the whole-inventory
-- classification.
WITH params AS (
  SELECT
    :'evaluated_at'::timestamptz AS evaluated_at,
    :'evaluated_at'::timestamptz - INTERVAL '60 days' AS linked_receipt_cutoff,
    :'evaluated_at'::timestamptz + INTERVAL '5 minutes' AS receipt_future_tolerance
),
package_members AS (
  -- The combined statement applied SELECT DISTINCT here, which forced a sort
  -- over the whole membership expansion. Every metric below is already a
  -- COUNT(DISTINCT ...), so duplicate membership rows cannot change a result
  -- and the inner dedupe is redundant work. Dropping it is the single largest
  -- saving in this block, because the planner assumes 100 rows per
  -- jsonb_array_elements_text call and sizes the sort from that assumption.
  SELECT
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
    CASE
      WHEN e.id IS NULL THEN false
      WHEN e."receivedAt" IS NULL THEN false
      WHEN e."receivedAt" > prm.receipt_future_tolerance THEN false
      ELSE e."receivedAt" <= prm.linked_receipt_cutoff
    END AS passes_linked_receipt_gate
  FROM package_members pm
  JOIN "LeadAllocation" a ON a.id = pm.allocation_id
  JOIN "LeadInventoryItem" i ON i.id = a."leadInventoryItemId"
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  CROSS JOIN params prm
)
SELECT
  'unreleased_package_impact' AS metric_block,
  jsonb_build_object(
    'unreleased_package_count', COUNT(DISTINCT package_id),
    'exact_allocation_membership_count', COUNT(DISTINCT allocation_id),
    'affected_unreleased_package_count',
      COUNT(DISTINCT package_id) FILTER (WHERE NOT passes_linked_receipt_gate),
    'affected_exact_allocation_count',
      COUNT(DISTINCT allocation_id) FILTER (WHERE NOT passes_linked_receipt_gate),
    'affected_order_count',
      COUNT(DISTINCT order_id) FILTER (WHERE NOT passes_linked_receipt_gate)
  ) AS value
FROM unreleased_package_impact;

ROLLBACK;

\echo ''
\echo '=== Q4 selection prefilter impact, pricing tiers, historical imports ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: the selection prefilter already requires inventoryClass='aged' AND
-- status='available', so every metric in this block is seeded by
-- LeadInventoryItem(inventoryClass, status) instead of a full-table scan. The
-- prefilter conditions move from a computed boolean column into WHERE, which is
-- result-equivalent because COUNT(*) FILTER and WHERE both drop false and null.
WITH params AS (
  SELECT
    :'evaluated_at'::timestamptz AS evaluated_at,
    :'evaluated_at'::timestamptz - INTERVAL '30 days' AS priced_age_cutoff,
    :'evaluated_at'::timestamptz - INTERVAL '60 days' AS linked_receipt_cutoff,
    :'evaluated_at'::timestamptz + INTERVAL '5 minutes' AS receipt_future_tolerance
),
candidate AS (
  SELECT
    i.id,
    i."originClientAccountId",
    i."phoneFingerprint",
    i."emailFingerprint",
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
    CASE
      WHEN e.id IS NULL THEN false
      WHEN e."receivedAt" IS NULL THEN false
      WHEN e."receivedAt" > prm.receipt_future_tolerance THEN false
      ELSE e."receivedAt" <= prm.linked_receipt_cutoff
    END AS passes_linked_receipt_gate
  FROM "LeadInventoryItem" i
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  CROSS JOIN params prm
  WHERE i."inventoryClass"::text = 'aged'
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
),
removed_by_tier AS (
  SELECT
    pricing_age_tier,
    list_price_cents,
    COUNT(*)::bigint AS removed_inventory_count,
    SUM(list_price_cents)::bigint AS estimated_list_value_cents
  FROM candidate
  WHERE NOT passes_linked_receipt_gate
  GROUP BY pricing_age_tier, list_price_cents
)
SELECT
  'selection_prefilter_impact' AS metric_block,
  jsonb_build_object(
    'label', 'global SQL selection prefilter; not canonical buyer eligibility',
    'before_linked_receipt_gate', COUNT(*),
    'after_linked_receipt_gate',
      COUNT(*) FILTER (WHERE passes_linked_receipt_gate),
    'removed_by_linked_receipt_gate',
      COUNT(*) FILTER (WHERE NOT passes_linked_receipt_gate),
    'removed_estimated_list_value_cents',
      COALESCE(SUM(list_price_cents) FILTER (
        WHERE NOT passes_linked_receipt_gate
      ), 0)
  ) AS value
FROM candidate
UNION ALL
SELECT
  'removed_by_generated_age_pricing_tier' AS metric_block,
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
  ), '[]'::jsonb) AS value
UNION ALL
SELECT
  'historical_import_impact' AS metric_block,
  jsonb_build_object(
    'before_count', COUNT(*) FILTER (WHERE is_historical_import),
    'after_count',
      COUNT(*) FILTER (WHERE is_historical_import AND passes_linked_receipt_gate),
    'removed_count',
      COUNT(*) FILTER (
        WHERE is_historical_import AND NOT passes_linked_receipt_gate
      ),
    'removed_estimated_list_value_cents',
      COALESCE(SUM(list_price_cents) FILTER (
        WHERE is_historical_import AND NOT passes_linked_receipt_gate
      ), 0)
  ) AS value
FROM candidate
UNION ALL
SELECT
  'canonical_eligibility_omissions' AS metric_block,
  jsonb_build_object(
    'canonical_buyer_eligible_count', NULL,
    'rows_still_requiring_runtime_buyer_classifier',
      COUNT(*) FILTER (WHERE passes_linked_receipt_gate),
    'origin_stamped_rows_in_after_prefilter',
      COUNT(*) FILTER (
        WHERE passes_linked_receipt_gate
          AND "originClientAccountId" IS NOT NULL
      ),
    'origin_unstamped_rows_in_after_prefilter',
      COUNT(*) FILTER (
        WHERE passes_linked_receipt_gate
          AND "originClientAccountId" IS NULL
      ),
    'stored_identity_fingerprints_missing_in_after_prefilter',
      COUNT(*) FILTER (
        WHERE passes_linked_receipt_gate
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
  ) AS value
FROM candidate;

ROLLBACK;

\echo ''
\echo '=== Q5 live facet impact ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: the live facet gate also requires the selection prefilter, so this is
-- seeded the same way as Q4. The proof and verification tables are joined on
-- their unique leadUid indexes and are reached only from this block, instead of
-- being joined into a whole-inventory classification used by every metric. The
-- active-hold reduction became NOT EXISTS, which stops at the first matching
-- allocation on LeadAllocation(leadInventoryItemId) rather than building a
-- DISTINCT set over every held allocation first.
WITH params AS (
  SELECT
    :'evaluated_at'::timestamptz AS evaluated_at,
    :'evaluated_at'::timestamptz - INTERVAL '30 days' AS priced_age_cutoff,
    :'evaluated_at'::timestamptz - INTERVAL '60 days' AS linked_receipt_cutoff,
    :'evaluated_at'::timestamptz + INTERVAL '5 minutes' AS receipt_future_tolerance
),
live_facet AS (
  SELECT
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
  CROSS JOIN params prm
  WHERE i."inventoryClass"::text = 'aged'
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
    AND NOT EXISTS (
      SELECT 1
      FROM "LeadAllocation" a
      WHERE a."leadInventoryItemId" = i.id
        AND a.status IN ('reserved', 'delivering', 'committed', 'review_required')
    )
    AND i."quarantineReason" IS NULL
    AND i."withdrawnAt" IS NULL
    AND (i."expiredAt" IS NULL OR i."expiredAt" > prm.evaluated_at)
    AND i."fulfillmentCount" < i."maxFulfillments"
    AND COALESCE(p."proofStatus"::text, 'UNREVIEWED')
      NOT IN ('REJECTED', 'PROOF_MISSING')
    AND (
      COALESCE(p."proofStatus"::text, 'UNREVIEWED') = 'PROOF_ATTACHED'
      OR LOWER(BTRIM(COALESCE(
           NULLIF(e."enrichmentMetadataJson"->>'sourceLane', ''),
           CONCAT(e."sourceProvider"::text, '_', e."sourceSystem"::text)
         ))) NOT IN ('leadcapture_io', 'leadconduit_facebook')
    )
    AND COALESCE(v."verificationStatus"::text, 'UNCHECKED') = 'PASSED'
    AND COALESCE(v."duplicateStatus"::text, 'UNCHECKED') = 'UNIQUE'
)
SELECT
  'live_facet_impact' AS metric_block,
  jsonb_build_object(
    'label', 'live facet static availability; not canonical buyer eligibility',
    'before_linked_receipt_gate', COUNT(*),
    'after_linked_receipt_gate',
      COUNT(*) FILTER (WHERE passes_linked_receipt_gate),
    'removed_by_linked_receipt_gate',
      COUNT(*) FILTER (WHERE NOT passes_linked_receipt_gate)
  ) AS value
FROM live_facet;

ROLLBACK;

\echo ''
\echo '=== Q6 disputed #188 LeadCapture cohort ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: the cohort count is defined over all inventory classes, so this block
-- cannot be seeded by inventoryClass. It is seeded by
-- LeadInventoryItem(originClientAccountId) IS NULL instead, which a btree index
-- serves because PostgreSQL indexes nulls, and the two provider predicates
-- reduce it further.
WITH params AS (
  SELECT
    :'evaluated_at'::timestamptz AS evaluated_at,
    :'evaluated_at'::timestamptz - INTERVAL '30 days' AS priced_age_cutoff,
    :'evaluated_at'::timestamptz - INTERVAL '60 days' AS linked_receipt_cutoff,
    :'evaluated_at'::timestamptz + INTERVAL '5 minutes' AS receipt_future_tolerance
),
cohort AS (
  SELECT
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
  CROSS JOIN params prm
  WHERE i."originClientAccountId" IS NULL
    AND i."sourceProvider"::text = 'leadcapture_io'
    AND e."sourceProvider"::text = 'leadcapture_io'
    AND e."sourceSystem"::text <> 'csv_import'
)
SELECT
  'disputed_188_leadcapture_cohort' AS metric_block,
  jsonb_build_object(
    'cohort_count', COUNT(*),
    'selection_prefilter_before_count',
      COUNT(*) FILTER (WHERE is_selection_prefilter_before),
    'selection_prefilter_after_count',
      COUNT(*) FILTER (
        WHERE is_selection_prefilter_before AND passes_linked_receipt_gate
      ),
    'removed_by_linked_receipt_gate_count',
      COUNT(*) FILTER (
        WHERE is_selection_prefilter_before AND NOT passes_linked_receipt_gate
      )
  ) AS value
FROM cohort;

ROLLBACK;

\echo ''
\echo '=== Q7 receipt provenance census (whole corpus; run last) ==='
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '45s';

-- Scope: this is the one metric whose definition covers every inventory class,
-- so it keeps a whole-corpus scan. It is deliberately last because it is the
-- only block that cannot be bounded, and because every other number survives
-- its loss. It still touches three tables rather than six and carries no proof,
-- verification, allocation, or package work.
--
-- If this block alone exceeds 30 seconds, report the other six and record this
-- one as not obtained. Do not raise the timeout.
WITH params AS (
  SELECT
    :'evaluated_at'::timestamptz AS evaluated_at,
    :'evaluated_at'::timestamptz - INTERVAL '30 days' AS priced_age_cutoff,
    :'evaluated_at'::timestamptz + INTERVAL '5 minutes' AS receipt_future_tolerance
),
receipt_quality AS (
  SELECT
    CASE
      WHEN e.id IS NULL THEN 'missing_linked_event'
      WHEN e."receivedAt" IS NULL THEN 'missing_linked_received_at'
      WHEN e."receivedAt" > prm.receipt_future_tolerance
        THEN 'ambiguous_future_linked_received_at'
      ELSE 'verified_linked_received_at'
    END AS receipt_evidence_class,
    COUNT(*)::bigint AS inventory_count,
    COUNT(*) FILTER (
      WHERE i."inventoryClass"::text = 'aged'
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
    )::bigint AS selection_prefilter_before_count
  FROM "LeadInventoryItem" i
  JOIN "InventoryLot" lot ON lot.id = i."inventoryLotId"
  LEFT JOIN "SourceLeadEvent" e ON e.id = i."sourceLeadEventId"
  CROSS JOIN params prm
  GROUP BY 1
)
SELECT
  'receipt_evidence' AS metric_block,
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
  ), '[]'::jsonb) AS value;

ROLLBACK;

\echo ''
\echo '=== pack complete ==='
