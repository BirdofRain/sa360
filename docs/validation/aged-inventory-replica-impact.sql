-- SUPERSEDED — DO NOT EXECUTE AGAINST PRODUCTION.
--
-- This statement timed out twice against production at the approved 30-second
-- statement_timeout. Production stayed healthy, nothing was written, and no
-- aggregate was returned.
--
-- Run aged-inventory-replica-impact-optimized.sql instead. It computes the same
-- ten metric blocks from the same definitions and is validated to return
-- identical results; see aged-inventory-replica-query-pack.md section 6.
--
-- This file is kept as the definition of record for the metrics, and as the
-- reference implementation that the optimized pack is differentially tested
-- against by scripts/validate-aged-inventory-query-pack.py.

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
