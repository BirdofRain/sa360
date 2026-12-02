#!/usr/bin/env python3
"""Differential validation for the aged-inventory 60-day impact assessment.

Runs the original combined statement
(docs/validation/aged-inventory-replica-impact.sql) and the optimized pack
(docs/validation/aged-inventory-replica-impact-optimized.sql) against the same
fixture data and asserts that every metric matches, then reports the wall time
of each.

The fixtures live in throwaway schemas inside the local sa360_test database and
are reached by setting search_path, so each query runs in its own session and
its own read-only transaction exactly as it would in production. Fixture tables
are created with CREATE TABLE ... WITH NO DATA, which copies column types but
not constraints, so cases that the production foreign keys make unreachable --
an inventory row with no linked source event, for instance -- are still
representable and still comparable between the two implementations.

Index definitions are copied from the real public tables, so neither query gets
an index that production does not have.

Usage:
    python3 scripts/validate-aged-inventory-query-pack.py [--rows N]

Requires SA360_TEST_DATABASE_URL to point at the local test database. Writes
nothing outside its own fixture schemas and never touches public tables.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
ORIGINAL_SQL = REPO / "docs/validation/aged-inventory-replica-impact.sql"
OPTIMIZED_SQL = REPO / "docs/validation/aged-inventory-replica-impact-optimized.sql"

FIXTURE_TABLES = [
    "InventoryLot",
    "SourceLeadEvent",
    "LeadInventoryItem",
    "LeadProof",
    "LeadVerificationResult",
    "LeadAllocation",
    "LeadDeliveryExportPackage",
]

# Pinned so both implementations evaluate the same instant. The original reads
# CURRENT_TIMESTAMP; the harness substitutes this literal for it.
EVALUATED_AT = "2026-12-02 12:00:00+00"

VALID_STATES = [
    "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "FL", "GA", "HI", "ID",
    "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD", "MA", "MI", "MN", "MS",
    "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK",
    "OR", "PA", "RI", "SC", "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV",
    "WI", "WY", "DC",
]


def db_url() -> str:
    url = os.environ.get("SA360_TEST_DATABASE_URL")
    if not url:
        env = REPO / ".env"
        if env.exists():
            for line in env.read_text().splitlines():
                if line.startswith("SA360_TEST_DATABASE_URL="):
                    url = line.split("=", 1)[1].strip()
                    break
    if not url:
        sys.exit("SA360_TEST_DATABASE_URL is not set")
    host = re.search(r"@([^/:]+)", url)
    name = url.rsplit("/", 1)[-1].split("?")[0]
    if not host or host.group(1) not in ("127.0.0.1", "localhost"):
        sys.exit("refusing to run: test database URL is not localhost")
    if "test" not in name:
        sys.exit(f"refusing to run: database name {name!r} does not contain 'test'")
    return url


def psql(url: str, sql: str, *, schema: str | None = None, timeout: int = 900,
         tuples_only: bool = True) -> str:
    env = dict(os.environ)
    if schema:
        env["PGOPTIONS"] = f"-c search_path={schema},public"
    args = ["psql", url, "-v", "ON_ERROR_STOP=1", "-X", "-c", sql]
    if tuples_only:
        args[4:4] = ["-At"]
    out = subprocess.run(args, capture_output=True, text=True, env=env, timeout=timeout)
    if out.returncode != 0:
        raise RuntimeError(f"psql failed:\n{out.stderr.strip()}\n--- sql ---\n{sql[:2000]}")
    return out.stdout.strip()


def build_schema(url: str, schema: str) -> None:
    """Create a fixture schema whose tables mirror public in type and index."""
    psql(url, f'DROP SCHEMA IF EXISTS {schema} CASCADE; CREATE SCHEMA {schema};')
    for table in FIXTURE_TABLES:
        psql(url, f'CREATE TABLE {schema}."{table}" AS '
                  f'SELECT * FROM public."{table}" WITH NO DATA;')
    defs = psql(url, """
        SELECT indexdef FROM pg_indexes
        WHERE schemaname = 'public' AND tablename = ANY(%s)
    """ % ("ARRAY[" + ",".join(f"'{t}'" for t in FIXTURE_TABLES) + "]"))
    for i, line in enumerate(d for d in defs.splitlines() if d.strip()):
        stmt = line.replace(" ON public.", f" ON {schema}.")
        stmt = re.sub(r'INDEX "[^"]+" ON', f'INDEX "fx{i}_{schema}" ON', stmt)
        psql(url, stmt + ";")


def lot(lot_id: str, status: str) -> str:
    return (
        f"""INSERT INTO "InventoryLot"(id,"lotKey","displayName","sourceProvider",
        "sourceLane","nicheKey","inventoryClass","exclusivityMode",status,
        "createdAt","updatedAt") VALUES
        ('{lot_id}','{lot_id}','{lot_id}','leadcapture_io','lane','niche',
         'aged','shared','{status}','{EVALUATED_AT}','{EVALUATED_AT}');"""
    )


def event(ev_id: str, *, received: str | None, provider="leadcapture_io",
          system="leadcapture_io_nextgen", stype="webhook", route_key=None,
          lead_uid=None, lane=None, bulk_import=None, record_class=None) -> str:
    enrich = {}
    if lane:
        enrich["sourceLane"] = lane
    if record_class:
        enrich["recordClass"] = record_class
    return (
        f"""INSERT INTO "SourceLeadEvent"(id,"sourceProvider","sourceSystem",
        "sourceType","sourceRouteKey","sourceLeadUid",status,"rawPayloadJson",
        "receivedAt","createdAt","updatedAt","enrichmentMetadataJson","bulkImportId")
        VALUES ('{ev_id}','{provider}','{system}','{stype}',
        {'NULL' if route_key is None else chr(39) + route_key + chr(39)},
        {'NULL' if lead_uid is None else chr(39) + lead_uid + chr(39)},
        'normalized','{{}}'::jsonb,
        {'NULL' if received is None else chr(39) + received + chr(39)},
        '{EVALUATED_AT}','{EVALUATED_AT}','{json.dumps(enrich)}'::jsonb,
        {'NULL' if bulk_import is None else chr(39) + bulk_import + chr(39)});"""
    )


def item(item_id: str, *, lot_id: str, ev_id: str, generated: str,
         state="FL", klass="aged", status="available", max_f=1, count_f=0,
         origin=None, provider="leadcapture_io", quarantine=None,
         withdrawn=None, expired=None, commerce_excluded=None,
         phone_fp="pfp", email_fp="efp") -> str:
    def q(v):
        return "NULL" if v is None else f"'{v}'"
    return (
        f"""INSERT INTO "LeadInventoryItem"(id,"inventoryLotId","sourceLeadEventId",
        "generatedAt","normalizedState","nicheKey","sourceProvider","sourceLane",
        "inventoryClass","exclusivityMode",status,"quarantineReason","withdrawnAt",
        "expiredAt","maxFulfillments","fulfillmentCount","createdAt","updatedAt",
        "phoneFingerprint","emailFingerprint","commerceExcludedAt","originClientAccountId")
        VALUES ('{item_id}','{lot_id}','{ev_id}','{generated}',{q(state)},'niche',
        '{provider}','lane','{klass}','shared','{status}',{q(quarantine)},
        {q(withdrawn)},{q(expired)},{max_f},{count_f},'{EVALUATED_AT}',
        '{EVALUATED_AT}',{q(phone_fp)},{q(email_fp)},{q(commerce_excluded)},
        {q(origin)});"""
    )


def proof(lead_uid: str, status: str) -> str:
    return (
        f"""INSERT INTO "LeadProof"(id,"leadUid","proofStatus","createdAt","updatedAt")
        VALUES ('pr_{lead_uid}','{lead_uid}','{status}','{EVALUATED_AT}','{EVALUATED_AT}');"""
    )


def verification(lead_uid: str, vstatus: str, dstatus: str) -> str:
    return (
        f"""INSERT INTO "LeadVerificationResult"(id,"leadUid","verificationStatus",
        "duplicateStatus","createdAt","updatedAt") VALUES
        ('vr_{lead_uid}','{lead_uid}','{vstatus}','{dstatus}','{EVALUATED_AT}','{EVALUATED_AT}');"""
    )


def allocation(alloc_id: str, *, item_id: str | None, order_id: str,
               status: str, ev_id: str) -> str:
    return (
        f"""INSERT INTO "LeadAllocation"(id,"sourceLeadEventId","leadOrderId",
        "clientAccountId",status,"allocationPolicyVersion","decisionReasonsJson",
        "candidateCount","idempotencyKey","proposedAt","createdAt","updatedAt",
        "leadInventoryItemId") VALUES ('{alloc_id}','{ev_id}','{order_id}','client',
        '{status}','v1','[]'::jsonb,1,'{alloc_id}','{EVALUATED_AT}','{EVALUATED_AT}',
        '{EVALUATED_AT}',{'NULL' if item_id is None else chr(39) + item_id + chr(39)});"""
    )


def package(pkg_id: str, *, order_id: str, allocation_ids, delivered: bool) -> str:
    payload = json.dumps(allocation_ids) if isinstance(allocation_ids, list) \
        else allocation_ids
    return (
        f"""INSERT INTO "LeadDeliveryExportPackage"(id,"leadOrderId","clientAccountId",
        format,"rowCount","contentSha256","idempotencyKey","fieldSchemaVersion",
        "allocationIdsJson","csvContent","createdAt","spreadsheetDeliveredAt")
        VALUES ('{pkg_id}','{order_id}','client','csv',1,'{pkg_id}','{pkg_id}','v4',
        '{payload}'::jsonb,'','{EVALUATED_AT}',
        {f"'{EVALUATED_AT}'" if delivered else 'NULL'});"""
    )


def days(n: int) -> str:
    """A timestamp literal n days before the pinned evaluation instant."""
    return f"{EVALUATED_AT}'::timestamptz - INTERVAL '{n} days"


def load_boundary_fixture(url: str, schema: str) -> None:
    """The thirteen documented boundary scenarios, as one statement batch."""
    stmts = [
        lot("lot_active", "active"),
        lot("lot_paused", "paused"),
        # Receipt-age boundary: 59 days fails the 60-day gate, 60 and 61 pass.
        event("ev59", received=days(59), lead_uid="u59", lane="leadcapture_io"),
        event("ev60", received=days(60), lead_uid="u60", lane="other_lane"),
        event("ev61", received=days(61), lead_uid="u61", lane="other_lane"),
        event("evnull", received=None, lead_uid="unull"),
        event("evfuture", received=f"{EVALUATED_AT}'::timestamptz + INTERVAL '1 day",
              lead_uid="ufut"),
        # Historical CSV import inside the removed set.
        event("evimport", received=days(10), stype="bulk_import",
              system="csv_import", lead_uid="uimp", bulk_import="bulk1"),
        # Disputed #188 LeadCapture cohort member.
        event("ev188", received=days(10), lead_uid="u188"),
        # Internal pilot exclusions, one per excluded key.
        event("evpilot", received=days(90),
              route_key="company_sheets_internal_pilot", lead_uid="upilot"),
        event("evpilot2", received=days(90),
              record_class="company_sheets_internal_pilot", lead_uid="upilot2"),
        event("evfresh", received=days(90), lead_uid="ufresh"),
        event("evreserved", received=days(90), lead_uid="ures"),
        event("evquar", received=days(90), lead_uid="uquar"),
        event("evcap", received=days(90), lead_uid="ucap"),
        event("evpaused", received=days(90), lead_uid="upaused"),
        event("evbadstate", received=days(90), lead_uid="ubad"),
        event("evnostate", received=days(90), lead_uid="unost"),
        event("evexcluded", received=days(90), lead_uid="uexcl"),

        # generatedAt placements pick the pricing tier: 100d -> COMMERCE_3_6_MO
        # (400 cents), 400d -> COMMERCE_12_MO_PLUS (100 cents).
        item("it59", lot_id="lot_active", ev_id="ev59", generated=days(100)),
        item("it60", lot_id="lot_active", ev_id="ev60", generated=days(100)),
        item("it61", lot_id="lot_active", ev_id="ev61", generated=days(100)),
        item("itnull", lot_id="lot_active", ev_id="evnull", generated=days(100)),
        item("itfuture", lot_id="lot_active", ev_id="evfuture", generated=days(100)),
        item("itimport", lot_id="lot_active", ev_id="evimport", generated=days(400)),
        item("it188", lot_id="lot_active", ev_id="ev188", generated=days(100),
             origin=None),
        # A linked event that does not exist: unreachable in production because
        # the foreign key is NOT NULL, but the metric defines a class for it.
        item("itorphan", lot_id="lot_active", ev_id="ev_does_not_exist",
             generated=days(100)),
        item("itpilot", lot_id="lot_active", ev_id="evpilot", generated=days(100)),
        item("itpilot2", lot_id="lot_active", ev_id="evpilot2", generated=days(100)),
        item("itpaused", lot_id="lot_paused", ev_id="evpaused", generated=days(100)),
        item("itfresh", lot_id="lot_active", ev_id="evfresh", generated=days(100),
             klass="fresh"),
        item("itreserved", lot_id="lot_active", ev_id="evreserved",
             generated=days(100), status="reserved"),
        item("itquar", lot_id="lot_active", ev_id="evquar", generated=days(100),
             status="quarantined"),
        # Capacity exhausted: excluded from the live facet, kept by the prefilter.
        item("itcap", lot_id="lot_active", ev_id="evcap", generated=days(100),
             max_f=1, count_f=1),
        item("itbadstate", lot_id="lot_active", ev_id="evbadstate",
             generated=days(100), state="ZZ"),
        item("itnostate", lot_id="lot_active", ev_id="evnostate",
             generated=days(100), state=None),
        item("itexcluded", lot_id="lot_active", ev_id="evexcluded",
             generated=days(100), commerce_excluded=days(1)),

        # Proof and verification: a rejected proof and a failed verification
        # each drop a row from the live facet only.
        proof("u59", "REJECTED"),
        proof("u60", "PROOF_ATTACHED"),
        proof("u61", "UNREVIEWED"),
        verification("u59", "PASSED", "UNIQUE"),
        verification("u60", "PASSED", "UNIQUE"),
        verification("u61", "FAILED", "UNIQUE"),
        verification("unull", "PASSED", "UNIQUE"),
        verification("ufut", "PASSED", "UNIQUE"),
        verification("uimp", "PASSED", "UNIQUE"),
        verification("u188", "PASSED", "UNIQUE"),
        verification("ucap", "PASSED", "UNIQUE"),

        # reserved is an active hold and an open reservation; committed is an
        # active hold but not an open reservation; released is neither.
        allocation("al_res", item_id="itnull", order_id="ord1",
                   status="reserved", ev_id="evnull"),
        allocation("al_commit", item_id="it60", order_id="ord2",
                   status="committed", ev_id="ev60"),
        allocation("al_rel", item_id="it61", order_id="ord3",
                   status="released", ev_id="ev61"),
        allocation("al_review", item_id="itfuture", order_id="ord1",
                   status="review_required", ev_id="evfuture"),
        allocation("al_noitem", item_id=None, order_id="ord4",
                   status="reserved", ev_id="ev59"),

        # Duplicate ids inside one package must count once. A delivered package
        # is excluded. A non-array json value yields no membership.
        package("pkg_dup", order_id="ord1",
                allocation_ids=["al_res", "al_res"], delivered=False),
        package("pkg_ok", order_id="ord3", allocation_ids=["al_rel"],
                delivered=False),
        package("pkg_delivered", order_id="ord2",
                allocation_ids=["al_commit"], delivered=True),
        package("pkg_badjson", order_id="ord4",
                allocation_ids='{"not": "an array"}', delivered=False),
    ]
    psql(url, "\n".join(stmts), schema=schema)
    psql(url, f"ANALYZE {schema}.\"LeadInventoryItem\";", schema=schema)
    for t in FIXTURE_TABLES:
        psql(url, f'ANALYZE {schema}."{t}";')


def load_volume_fixture(url: str, schema: str, rows: int) -> None:
    """Randomized inventory at representative volume, generated server-side."""
    states = "ARRAY[" + ",".join(f"'{s}'" for s in VALID_STATES) + "]"
    psql(url, lot("lot_active", "active"), schema=schema)
    psql(url, lot("lot_paused", "paused"), schema=schema)
    psql(url, f"""
        INSERT INTO "SourceLeadEvent"(id,"sourceProvider","sourceSystem",
          "sourceType","sourceRouteKey","sourceLeadUid",status,"rawPayloadJson",
          "receivedAt","createdAt","updatedAt","enrichmentMetadataJson","bulkImportId")
        SELECT
          'ev'||g,
          (ARRAY['leadcapture_io','facebook','manual_import']::"SourceLeadProvider"[])[1+(g%3)],
          (ARRAY['leadcapture_io_nextgen','csv_import','meta_lead_ads']::"SourceLeadSystem"[])[1+(g%3)],
          (ARRAY['webhook','bulk_import','lead_form']::"SourceLeadType"[])[1+(g%3)],
          CASE WHEN g%97=0 THEN 'company_sheets_internal_pilot' ELSE 'route_'||(g%11) END,
          'uid'||g,
          'normalized','{{}}'::jsonb,
          -- 1 in 300 has no receipt, 1 in 301 is implausibly in the future, the
          -- rest spread across 0..219 days so both sides of the 60-day gate are
          -- well populated.
          CASE WHEN g%300=0 THEN NULL
               WHEN g%301=0 THEN '{EVALUATED_AT}'::timestamptz + INTERVAL '2 days'
               ELSE '{EVALUATED_AT}'::timestamptz - ((g%220)||' days')::interval END,
          '{EVALUATED_AT}','{EVALUATED_AT}',
          CASE WHEN g%89=0
               THEN '{{"recordClass":"company_sheets_internal_pilot"}}'::jsonb
               WHEN g%7=0 THEN '{{"sourceLane":"leadcapture_io"}}'::jsonb
               ELSE '{{"sourceLane":"other_lane"}}'::jsonb END,
          CASE WHEN g%53=0 THEN 'bulk'||g ELSE NULL END
        FROM generate_series(1,{rows}) g;
    """, schema=schema)
    psql(url, f"""
        INSERT INTO "LeadInventoryItem"(id,"inventoryLotId","sourceLeadEventId",
          "generatedAt","normalizedState","nicheKey","sourceProvider","sourceLane",
          "inventoryClass","exclusivityMode",status,"quarantineReason","withdrawnAt",
          "expiredAt","maxFulfillments","fulfillmentCount","createdAt","updatedAt",
          "phoneFingerprint","emailFingerprint","commerceExcludedAt",
          "originClientAccountId")
        SELECT
          'it'||g,
          CASE WHEN g%41=0 THEN 'lot_paused' ELSE 'lot_active' END,
          -- 1 in 500 points at an event id that does not exist.
          CASE WHEN g%500=0 THEN 'missing_'||g ELSE 'ev'||g END,
          '{EVALUATED_AT}'::timestamptz - ((g%500)||' days')::interval,
          CASE WHEN g%211=0 THEN NULL
               WHEN g%212=0 THEN 'ZZ'
               ELSE ({states})[1+(g%51)] END,
          'niche_'||(g%5),
          (ARRAY['leadcapture_io','facebook','manual_import']::"SourceLeadProvider"[])[1+(g%3)],
          'lane','aged'::"LeadInventoryClass",'shared',
          CASE WHEN g%11=0 THEN 'reserved'::"LeadInventoryItemStatus"
               WHEN g%23=0 THEN 'quarantined'::"LeadInventoryItemStatus"
               ELSE 'available'::"LeadInventoryItemStatus" END,
          CASE WHEN g%71=0 THEN 'quarantined_reason' ELSE NULL END,
          CASE WHEN g%73=0 THEN '{EVALUATED_AT}'::timestamptz ELSE NULL END,
          CASE WHEN g%79=0 THEN '{EVALUATED_AT}'::timestamptz - INTERVAL '1 day'
               ELSE NULL END,
          1, CASE WHEN g%31=0 THEN 1 ELSE 0 END,
          '{EVALUATED_AT}','{EVALUATED_AT}',
          CASE WHEN g%127=0 THEN NULL ELSE 'pfp'||g END,
          CASE WHEN g%127=0 THEN NULL ELSE 'efp'||g END,
          CASE WHEN g%101=0 THEN '{EVALUATED_AT}'::timestamptz ELSE NULL END,
          CASE WHEN g%3=0 THEN NULL ELSE 'client'||(g%7) END
        FROM generate_series(1,{rows}) g;
    """, schema=schema)
    # A realistic minority carry inventory classes other than aged, so the
    # whole-corpus receipt census has rows the bounded blocks must skip.
    psql(url, f"""
        UPDATE "LeadInventoryItem" SET "inventoryClass"='fresh'
        WHERE (right(id,1))::int IN (7,8);
    """, schema=schema)
    psql(url, f"""
        INSERT INTO "LeadProof"(id,"leadUid","proofStatus","createdAt","updatedAt")
        SELECT 'pr'||g,'uid'||g,
          (ARRAY['UNREVIEWED','PROOF_ATTACHED','PROOF_MISSING','REJECTED']::"LeadProofStatus"[])[1+(g%4)],
          '{EVALUATED_AT}','{EVALUATED_AT}'
        FROM generate_series(1,{rows},2) g;
    """, schema=schema)
    psql(url, f"""
        INSERT INTO "LeadVerificationResult"(id,"leadUid","verificationStatus",
          "duplicateStatus","createdAt","updatedAt")
        SELECT 'vr'||g,'uid'||g,
          (ARRAY['PASSED','PASSED','PASSED','FAILED']::"LeadVerificationStatus"[])[1+(g%4)],
          (ARRAY['UNIQUE','UNIQUE','UNIQUE','DUPLICATE_GLOBAL']::"LeadDuplicateStatus"[])[1+(g%4)],
          '{EVALUATED_AT}','{EVALUATED_AT}'
        FROM generate_series(1,{rows}) g;
    """, schema=schema)
    psql(url, f"""
        INSERT INTO "LeadAllocation"(id,"sourceLeadEventId","leadOrderId",
          "clientAccountId",status,"allocationPolicyVersion","decisionReasonsJson",
          "candidateCount","idempotencyKey","proposedAt","createdAt","updatedAt",
          "leadInventoryItemId")
        SELECT 'al'||g,'ev'||g,'ord'||(g%500),'client',
          (ARRAY['reserved','committed','released','delivering','review_required']::"LeadAllocationStatus"[])[1+(g%5)],
          'v1','[]'::jsonb,1,'al'||g,'{EVALUATED_AT}','{EVALUATED_AT}',
          '{EVALUATED_AT}','it'||g
        FROM generate_series(1,{rows},13) g;
    """, schema=schema)
    psql(url, f"""
        INSERT INTO "LeadDeliveryExportPackage"(id,"leadOrderId","clientAccountId",
          format,"rowCount","contentSha256","idempotencyKey","fieldSchemaVersion",
          "allocationIdsJson","csvContent","createdAt","spreadsheetDeliveredAt")
        SELECT 'pkg'||g,'ord'||(g%500),'client','csv',1,'sha'||g,'idem'||g,'v4',
          jsonb_build_array('al'||g,'al'||g,'al'||(g+13)),'','{EVALUATED_AT}',
          CASE WHEN g%3=0 THEN '{EVALUATED_AT}'::timestamptz ELSE NULL END
        FROM generate_series(1,{rows},13) g;
    """, schema=schema)
    for t in FIXTURE_TABLES:
        psql(url, f'ANALYZE {schema}."{t}";')


def strip_wrapper(sql: str) -> str:
    """Remove transaction and psql meta lines so a block can be embedded."""
    out = []
    for line in sql.splitlines():
        s = line.strip()
        if (s.startswith("BEGIN TRANSACTION") or s.startswith("SET LOCAL")
                or s.upper().startswith("ROLLBACK") or s.startswith("\\")
                or s.startswith("--")):
            continue
        out.append(line)
    return "\n".join(out).strip().rstrip(";")


def run_original(url: str, schema: str) -> tuple[dict, float]:
    body = strip_wrapper(ORIGINAL_SQL.read_text())
    body = body.replace("CURRENT_TIMESTAMP", f"'{EVALUATED_AT}'::timestamptz")
    wrapped = f"SELECT to_jsonb(s) FROM ({body}) s"
    start = time.monotonic()
    raw = psql(url, wrapped, schema=schema)
    elapsed = time.monotonic() - start
    row = json.loads(raw)
    row.pop("evaluated_at", None)
    return row, elapsed


def run_optimized(url: str, schema: str) -> tuple[dict, float, dict]:
    text = OPTIMIZED_SQL.read_text()
    blocks = re.findall(r"BEGIN TRANSACTION.*?\nROLLBACK;", text, re.S)
    merged: dict = {}
    per_block: dict = {}
    total = 0.0
    for idx, block in enumerate(blocks, start=1):
        body = strip_wrapper(block)
        body = body.replace(":'evaluated_at'", f"'{EVALUATED_AT}'")
        wrapped = f"SELECT jsonb_object_agg(metric_block, value) FROM ({body}) s"
        start = time.monotonic()
        raw = psql(url, wrapped, schema=schema)
        elapsed = time.monotonic() - start
        total += elapsed
        per_block[f"Q{idx}"] = elapsed
        merged.update(json.loads(raw))
    # The pack records the pinned boundary as its own block; the original
    # returned it as a column, which run_original drops. Compare metrics only.
    merged.pop("evaluated_at", None)
    return merged, total, per_block


def compare(original: dict, optimized: dict) -> list[str]:
    diffs = []
    for key in sorted(set(original) | set(optimized)):
        a, b = original.get(key), optimized.get(key)
        if a != b:
            diffs.append(f"  {key}\n    original : {json.dumps(a, sort_keys=True)}"
                         f"\n    optimized: {json.dumps(b, sort_keys=True)}")
    return diffs


def scenario(url: str, schema: str, label: str, loader) -> bool:
    print(f"\n{'=' * 78}\n{label}\n{'=' * 78}")
    build_schema(url, schema)
    loader(url, schema)
    counts = psql(url, 'SELECT (SELECT COUNT(*) FROM "LeadInventoryItem")||'
                       '\' inventory, \'||(SELECT COUNT(*) FROM "SourceLeadEvent")||'
                       '\' events, \'||(SELECT COUNT(*) FROM "LeadAllocation")||'
                       '\' allocations, \'||(SELECT COUNT(*) FROM '
                       '"LeadDeliveryExportPackage")||\' packages\'', schema=schema)
    print(f"fixture volume: {counts}")

    original, t_orig = run_original(url, schema)
    optimized, t_opt, per_block = run_optimized(url, schema)

    print(f"\noriginal combined statement : {t_orig:7.3f}s")
    print(f"optimized pack total        : {t_opt:7.3f}s "
          f"({t_orig / t_opt:.1f}x faster)" if t_opt else "")
    print("optimized per block         : " +
          ", ".join(f"{k} {v:.3f}s" for k, v in per_block.items()))
    slowest = max(per_block.values())
    print(f"slowest single block        : {slowest:7.3f}s "
          f"({'within' if slowest < 30 else 'OVER'} the 30s production limit)")

    diffs = compare(original, optimized)
    if diffs:
        print(f"\nMISMATCH in {len(diffs)} metric block(s):")
        print("\n".join(diffs))
        return False
    print(f"\nall {len(original)} metric blocks identical")
    for key in sorted(original):
        print(f"  {key} = {json.dumps(original[key], sort_keys=True)}")
    return True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rows", type=int, default=300_000,
                    help="inventory rows for the volume scenario")
    ap.add_argument("--keep", action="store_true",
                    help="leave fixture schemas in place for manual EXPLAIN")
    args = ap.parse_args()
    url = db_url()

    ok = True
    ok &= scenario(url, "fx_aged_boundary",
                   "Scenario A — documented boundary fixtures", load_boundary_fixture)
    ok &= scenario(url, "fx_aged_volume",
                   f"Scenario B — representative volume ({args.rows:,} inventory rows)",
                   lambda u, s: load_volume_fixture(u, s, args.rows))

    if not args.keep:
        for s in ("fx_aged_boundary", "fx_aged_volume"):
            psql(url, f"DROP SCHEMA IF EXISTS {s} CASCADE;")

    print(f"\n{'=' * 78}")
    print("RESULT: optimized pack is metric-identical to the original"
          if ok else "RESULT: FAILED — see mismatches above")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
