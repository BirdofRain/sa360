# Historical Meta Lead Recovery — plan and contract

Status: implemented, default off. No production Graph call, import, flag flip, credential write, subscription write, or migration is part of this change.

This lane is Ingestion. It does not add a Prisma migration. Checkpoints are operator-supplied JSON, not a new table. Admin C.O.C. does not render this preview; the operator surface is `POST /admin/v1/meta-lead-recovery/preview`. A screen in Admin C.O.C. is a Quality-lane dependency and is not required to run the preview.

## What production can do today

- `resolveMetaCapturePageToken` selects the credential for one numeric Page. A stored grant that is disabled, expired, or missing `leads_retrieval`, `pages_manage_ads`, or `pages_read_engagement` fails closed. A system-user credential is not a Page token.
- `exchangeSystemUserPageToken` reads `/me/accounts` and keeps only the access token whose Page id is exact. It never borrows another Page's token. That list still stops at 8 pages × 50 rows (400). Eight authorized Pages fit. This recovery engine does not raise that cap and does not call Page endpoints with the system-user token.
- `discoverMetaAuthorizedAssets` paginates `/{page-id}/leadgen_forms` with the same 8 × 50 cap, so it cannot see a form catalog past 400 forms. At least 884 forms are in scope. This engine does not use that collector.
- Live hydration is `GET /{leadgen-id}` in `fetchMetaLeadDetails`. There is no `GET /{form-id}/leads` client. This engine adds that edge only.

## receivedAt audit

`SourceLeadEvent.receivedAt` is when SA360 accepted the row (`@default(now())`). It is not the Meta submission time.

- Zapier capture sets the column to the processing clock and stores the form time on `normalizedPayloadJson.source.submitted_at` and `enrichmentMetadataJson.submittedAt`. The integration coverage asserts those two values differ.
- `settleMetaLeadCapture` copies `event.receivedAt` into the normalized `received_at`. It does not replace that column with Graph `created_time`. `created_time` becomes `submittedAt` through `captureFieldsFromFacebookLeadFields`.
- Aged-inventory generation explicitly refuses to fall back to `receivedAt`.

Historical import therefore writes:

| Clock | Where it lives |
| --- | --- |
| Meta creation time, unchanged | `historicalImport.graphCreatedTime` (raw Graph value) and `submittedAt` / `source.submitted_at` (normalized ISO) |
| Import clock | `SourceLeadEvent.receivedAt`, `historicalImport.importedAt`, `source.received_at` |

A lead with no parseable `created_time` is not imported. The engine does not invent a submission time from the import clock.

## Flags

Both flags are off unless the value is exactly `true`. This change does not set them.

| Flag | Default | Authorizes |
| --- | --- | --- |
| `SA360_META_HISTORICAL_LEAD_RECOVERY_ENABLED` | false | Read-only preview. Graph reads and canonical id lookups. No source-lead writes. |
| `SA360_META_HISTORICAL_LEAD_IMPORT_ENABLED` | false | Capture-only import. Also requires the recovery flag and the body confirmation `import-historical-meta-leads`. |

Import does not turn on intake, Graph fetch, routing, capture-intake, inventory, or subscription flags.

## Graph contract

Verified against the Lead Ads bulk-read guide (`GET /{form-id}/leads`) and the `time_created` filter operators. Fields requested, and no others:

`id`, `created_time`, `ad_id`, `ad_name`, `adset_id`, `adset_name`, `campaign_id`, `campaign_name`, `form_id`, `field_data`, `is_organic`, `platform`, `custom_disclaimer_responses`.

`form_name` is not in the bulk-read example. Form name comes from `/{page-id}/leadgen_forms` (`id`, `name`, `status`). `GET /{leadgen-id}` is not called. `paging.next` URLs are not followed because they embed access tokens. The client sends `after` and puts the token only in `Authorization`.

Date scope is `time_created` `GREATER_THAN_OR_EQUAL` (inclusive start) and `LESS_THAN` (exclusive end), unix seconds. The same bounds are applied to `created_time` locally. If Graph rejects the filter (error 100), the run switches to the local filter for the rest of that checkpoint.

Permissions stay the existing retrieval set enforced by `resolveMetaCapturePageToken`. Meta's bulk-read document also names `pages_show_list` and `ads_management`. Those are not a second gate here. A Graph permission error is counted and that Page or form is skipped. Another Page's token is not substituted.

Consent evidence is `custom_disclaimer_responses` on the stored Graph body. The operator report stores only whether any response was returned, and how many. Checkbox text is not copied into the report.

## Preview report

`POST /admin/v1/meta-lead-recovery/preview` with the admin key. The JSON report has:

- pages requested, finished, and in progress
- forms discovered and scanned
- observed `created_time` range and the requested window
- existing canonical ids, split into Zapier, Meta, incomplete settled, and unresolved existing
- potentially recoverable and import-eligible counts
- permission failures and inaccessible forms
- missing metadata, missing creation time, date-range exclusions, consent present / absent
- scan completeness and stop reason
- import eligibility with `importExecuted: false`
- checkpoint and progress

The report and checkpoint contain Page ids, form ids, form names, leadgen-id counts, and redacted diagnostics. They do not contain field answers, names, email, phone, tokens, or ciphertext. Leadgen ids are not listed.

## Checkpoint

Version 1. Scope key is the hash of sorted Page ids, sorted form ids, and the date window. A checkpoint from another scope is rejected and Graph is not called. Resume continues the form cursor or the lead cursor. Counts include only Graph pages that finished. A rate-limited page is retried from the same cursor.

Work stops at `maxGraphCalls` (default 40, max 500) so one request cannot walk the whole catalog. `concurrency` (default 2, max 4) applies to canonical classification of one lead page. Form and lead cursors stay ordered.

## Import contract

`POST /admin/v1/meta-lead-recovery/import` calls `importHistoricalMetaLeads`. The service refuses to run unless both flags are on and `confirmation` is `import-historical-meta-leads`. It re-reads Graph. It does not accept operator-supplied lead bodies.

For each in-window lead with a numeric leadgen id and a parseable `created_time`:

1. Take `withCanonicalSourceLeadLock` on `(facebook, meta_lead_ads, leadgen_id)`.
2. Load existing rows for that id only. Phone and email are not identity.
3. If any row exists, write nothing.
   - Settled Zapier (`intakeMethod = zapier_facebook`) is an existing Zapier lead.
   - Other settled complete rows are existing Meta leads.
   - Settled rows missing `submitted_at`, form id, or both contact and custom answers are `existingIncomplete`. They need a separate enrichment contract. This import does not fill them in.
   - Unsettled rows stay unresolved. Live fetch may still own them.
4. If none exist, insert one `sourceType = api_import` row with `receivedAt` set to the import clock, then `settleMetaLeadCapture` on that transaction.
5. On the new row only, set `enrichmentMetadataJson.historicalImport` (`sa360.meta_historical_lead_recovery.v1`, provenance `meta_historical_lead_import`). `intakeProvenance` stays `meta`. `intakeMethod` stays `meta_lead_ads`.

`settleMetaLeadCapture` does not enqueue routing, inventory, GHL, Sheets, external webhooks, CAPI, or aged fulfillment. Import does not call `processFacebookSourceLead`, `confirmFacebookFormAssociation`, or client creation. Ambiguous and unassociated ownership stay unresolved. A confirmed SourceFunnel is copied only when the existing capture-intake flag is already on, because that is `settleMetaLeadCapture`'s current read. This engine does not turn that flag on and does not create the association.

A Graph `form_id` that disagrees with the form that was queried is not imported.

Retries use `classifyMetaGraphResult`. Rate-limit and transient outcomes retry with backoff. Permission, auth, and not-found outcomes do not retry and do not advance a cursor past an unfinished rate limit.

## Out of scope

- Raising the `/me/accounts` 400-row cap.
- Enriching settled rows that already exist.
- Creating clients, SourceFunnel rows, subscriptions, or delivery jobs.
- Admin C.O.C. UI.
- Production credentials and live Graph.
