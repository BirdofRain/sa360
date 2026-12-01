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
