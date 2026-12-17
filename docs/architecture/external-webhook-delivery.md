# External webhook delivery foundation

Baseline `848f86c9`. This document is the receiver and receipt contract for the third fresh-lead destination. It does not enable delivery. `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` stays unset unless a later change sets it to the exact string `true`. The independently gated synthetic receiver test described below also defaults off.

The foundation stores one destination per client and one frozen receipt per source lead. It does not POST, does not start a worker, and does not add a lead-data GET route.

## Destinations

| Destination | Table | Role |
| --- | --- | --- |
| GHL location API | `ClientGhlDestination` | Primary CRM when live, cut over, internally approved, and the saved location is non-blank. The predicate is `isPersistedLiveDestination`. |
| External webhook | `ClientExternalWebhookDestination` | Primary CRM when `enabled` is true. Kind is `ghl_inbound` or `external_https`. |
| Company Sheets | `CompanySheetsDestination` | Parallel. Campaign dispatch is not a primary CRM arm. |
| Legacy custom webhook | `ClientCustomWebhookDestination` | Separate LF2 simulate path. This product does not set `enabled` on that row. |

`ghl_inbound` is a client-owned GoHighLevel inbound webhook URL. `external_https` is a Make scenario or another HTTPS endpoint the client operates. Both kinds are primary CRM. A client cannot have the live GHL location API armed and this row enabled at the same time. The database rejects that pair with `duplicate_primary_crm`. Sheets may run beside either primary CRM. Enabling this row does not set `ClientGhlDestination.deliveryEnabled`, `CompanySheetsDestination.campaignDispatchEnabled`, or `DeliveryTarget.enabled`.

The endpoint URL and the optional HMAC secret are AES-256-GCM ciphertext under `SA360_EXTERNAL_WEBHOOK_CREDENTIAL_KEY`. That key is not `SA360_CUSTOM_WEBHOOK_SECRET_KEY` and it is not a Meta, GHL, or Google token key. Reads return `endpointHost` only.

A URL or secret change must advance `revision`. An open attempt keeps the revision, host, and URL fingerprint it copied at insert.

## Idempotency and mapping

```text
external-webhook:{clientAccountId}:{sourceLeadEventId}
```

One attempt per client and source lead. The unique key is that string. A second insert for the same lead conflicts. Retries of a `retryable` attempt send the stored `payloadCanonicalJson` bytes. They do not call `findPublishedColumnMap` again.

Mapping mode is one of:

- `v3_canonical` — `fields` are the company Sheets v3 source fields from `companySheetsCampaignRowValues`. `columnMapId` is null.
- `published_column_map` — the caller passes the row `findPublishedColumnMap` would return (published funnel scope, otherwise published shared). `columnMapContentKey` is `column-map:{id}:v{version}` from `columnMapContentKey`. `fields` are the mapped cells from `customRowProjection`.

`dobAge` is `projectCampaignDobAge` for the same lead. `dateOfBirth` stays `YYYY-MM-DD` and is not shifted to America/New_York. Supplied age stays. A conflict stays on `dobAge.conflict` and in `warnings`. An age does not create a birthday. Aged-inventory 18–120 and max-86 gates are not applied.

In `v3_canonical`, `fields.date_of_birth` and `fields.consumer_age` equal `dobAge.dateOfBirth` and `dobAge.age`. In a published map, `fields.date_of_birth` is the sheet cell. A `date_america_new_york` transform may write `MM/DD/YYYY` there. Receivers that need the canonical birthday read `dobAge.dateOfBirth`.

`payloadSha256` is the hex SHA-256 of the canonical JSON (object keys sorted, UTF-8, no extra whitespace).

## Receipt

| Observation | `outcome` | Retried later |
| --- | --- | --- |
| No HTTP status, request never left, including a timeout before send | `retryable` | Yes, same bytes |
| Timeout, connection loss, 3xx, 408, 429, or 5xx after the bytes left | `uncertain` | No |
| 2xx | `http_accepted` | No |
| Other 4xx | `failed` | No |

`http_accepted` proves only `http_2xx`. Every receipt's `doesNotProve` is:

```json
["ghl_contact","ghl_workflow","ghl_note","ghl_location_api_success","sheets_row_appended","sms_sent","email_sent"]
```

A 2xx is not a location-API contact, workflow, or note. The sender must not follow redirects (`maxRedirects` 0). A 3xx is `uncertain`.

`recorded` means the payload is stored and the request has not left. `attempted` means a receipt was classified. Frozen columns cannot change. `http_accepted`, `failed`, and `uncertain` cannot be rewritten. `retryable` may be classified once.

## What the receiver gets

`POST` `application/json; charset=utf-8`. The body is the frozen canonical JSON. Headers:

| Header | Value |
| --- | --- |
| `X-SA360-Contract` | `sa360.external_webhook.lead.v1` |
| `X-SA360-Idempotency-Key` | `external-webhook:{clientAccountId}:{sourceLeadEventId}` |
| `X-SA360-Mapping-Mode` | `v3_canonical` or `published_column_map` |
| `X-SA360-Mapping-Content-Key` | content key, or empty for v3 |
| `X-SA360-Destination-Kind` | `ghl_inbound` or `external_https` |
| `X-SA360-Destination-Revision` | destination revision copied onto the attempt |
| `X-SA360-Signature` | `sha256=` plus hex HMAC-SHA256 of the raw body. Omitted when auth mode is `none`. |

The body is not a GHL contact-upsert payload and it does not contain GHL custom-field UUIDs.

### GoHighLevel inbound webhook

The client pastes the inbound webhook URL from the workflow trigger. The path is the credential. Auth mode stays `none`. SA360 does not create the contact through the location API.

Map workflow fields from the JSON:

- `fields.full_name`, `fields.first_name`, `fields.last_name`
- `fields.phone`, `fields.email`, `fields.state`
- `dobAge.dateOfBirth` for the birthday
- `fields.consumer_age` for age
- `idempotencyKey` if the workflow needs to ignore a duplicate POST

Respond `2xx` only after the trigger has accepted the body. That status does not tell SA360 that a contact, note, or workflow enrollment exists. Those remain GHL's job inside the workflow the client built.

### Make

Use a custom webhook trigger. Deduplicate on `idempotencyKey`. Read `fields` for the sheet-shaped values and `columns` when the scenario needs header order. When the destination auth mode is `hmac_sha256`, verify `X-SA360-Signature` over the raw body before accepting. A later duplicate of an accepted key should return `2xx` and do no second write. SA360 will not automatically retry an `uncertain` result.

## URL safety

`validateExternalWebhookUrl` refuses non-HTTPS, userinfo, fragments, localhost and other internal names, obfuscated IP literals, and any literal or resolved address in a private, loopback, link-local, CGNAT, documentation, or metadata range. One private answer rejects the whole set. The resolver is injected. This package does not call DNS by itself during tests.

The later sender resolves again immediately before connect, refuses redirects, and uses a 10 second timeout.

## SMS preference

`ClientDeliveryNotificationPreference` keeps channel `email`. Three columns are reserved for a later sender and do not send:

- `recipientPhoneE164` — operator E.164, not the consumer's phone
- `recipientPhoneVerifiedAt`
- `smsEnabled` — default false, and true only with the phone and the verification timestamp

The email on/off check is unchanged.

## Future authenticated GET

Not implemented. A later admin route may be:

`GET /api/admin/clients/:clientAccountId/external-webhook-attempts/:idempotencyKey`

Admin key only. It would return the frozen `payloadCanonicalJson` and the receipt. It would not return the endpoint URL, would not re-project the lead, and would not POST. It is not a public lead-data route. Portal, observer, and workspace keys are not this path.

## Sender and acceptance event

A recorded attempt, or a backoff-ready `retryable` attempt whose request never left, is claimed to `sending` before the socket opens. `sendCount` starts at 0 and increments on each claim. Three never-left failures end as terminal `failed`. Uncertain, redirect, and timeout outcomes are not claimed again. Recovery lists only enabled destinations and only when `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` is exact `true`. It does not set `enabled`. A `sending` row younger than 120 seconds is left alone, so a live POST is not started a second time.

A recorded attempt is claimed to `sending` before the socket opens. The POST connects only to one address returned by a fresh `validateExternalWebhookUrl` call. `lookup` returns that address and `autoSelectFamily` is off, so a later DNS answer cannot move the connection. TLS still uses the original hostname. Redirects are destroyed and stored as `uncertain`.

If `destination.revision`, `endpointUrlFingerprint`, `endpointHost`, or `kind` no longer matches the attempt, the sender stores `failed` and does not decrypt or POST. A crashed `sending` row older than 120 seconds is promoted to `uncertain` and is not POSTed again.

`SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` must be the exact string `true` before scheduling and again before any resolver or socket call. The queue is `external-webhook-delivery`, separate from Sheets and GHL.

Lane B reads a persisted `http_accepted` attempt through `externalWebhookAcceptanceEvent`:

```ts
{
  acceptanceId: string; // the attempt id
  clientAccountId: string;
  sourceLeadEventId: string;
  destinationId: string;
  attemptId: string;
  httpStatus: number;
  acceptedAt: string; // ISO httpAcceptedAt, stamped once when outcome first becomes http_accepted
}
```

This path does not send email or SMS.

## Lane B dependencies

Pure modules, no sender:

- `apps/api/src/lib/external-webhook-url-policy.ts`
- `apps/api/src/lib/external-webhook-credentials.ts`
- `apps/api/src/services/external-webhook/external-webhook-contract.ts`
- `apps/api/src/services/external-webhook/external-webhook-payload.ts`

Tables: `ClientExternalWebhookDestination`, `ExternalWebhookDeliveryAttempt`.

Preference columns: `recipientPhoneE164`, `recipientPhoneVerifiedAt`, `smsEnabled`.

The intake hook, queue, and sender insert `buildExternalWebhookAttemptRecord` inside the lead transaction and classify with `classifyExternalWebhookResponse`. A configuration miss returns. A database error is the only throw that can roll the lead back.

## Configuration API

Admin key only. A portal key, portal assertion, workspace key, or `x-sa360-admin-role: SA360_OBSERVER` is `403` before the admin key is accepted. Writes require `requestId` and `expectedRevision`. A repeated id with the same payload returns the stored result. A different payload for that id is `409 request_id_conflict`. A stale revision is `409 revision_conflict` and does not consume the id.

Responses contain kind, auth mode, hostname, enabled, revision, configuration validity, and whether a live native GHL destination would conflict. They do not contain the URL, the HMAC secret, or a raw payload.

| Method | Path | Effect |
| --- | --- | --- |
| GET | `/admin/v1/clients/:clientAccountId/external-webhook` | Safe status. Missing destination is revision 0. |
| PUT | same path | Create or replace a disabled destination. |
| PUT | `/admin/v1/clients/:clientAccountId/external-webhook/activation` | Enable or disable after validation. |
| POST | `/admin/v1/clients/:clientAccountId/external-webhook/preflight` | No write and no POST. |
| POST | `/admin/v1/clients/:clientAccountId/external-webhook/test-payload` | One admin-attested synthetic POST to an allowlisted sandbox host. |

`ghl_inbound` uses `authMode: none`. `external_https` may use `hmac_sha256`. The signing secret is encrypted and write-only. A new row starts disabled. Enabling rechecks HTTPS, public DNS, kind, credentials, and primary-CRM exclusivity. A live native GHL destination returns `409 primary_crm_conflict`. Google Sheets is not written. `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` is not set. `enabled: true` does not prove a lead was delivered. `http_accepted` proves only `http_2xx`. `provesCrmCreation` is always false.

Preflight keeps `canary.implemented: false` for the Team Workspace canary, which is not wired. It also returns the API-only `testPayload` readiness shape. The safe configuration `GET` adds static configuration/runtime blockers and test-payload readiness without returning the endpoint path, query, secret, or payload. `staticDeliveryGatesReady` is not a DNS, decryption, receiver, or downstream-CRM verification; activation and send still revalidate those conditions.

## Controlled synthetic receiver test

The admin-only test route sends `sa360.external_webhook.test.v1`, not a lead contract. It requires all of the following:

- `SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED` is exactly `true`;
- the saved destination is disabled and its revision matches;
- the exact saved hostname is listed in the comma-separated `SA360_EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS`;
- the caller supplies `approved: true`, a fresh UUID `requestId`, and the current `expectedRevision`;
- credentials decrypt and the endpoint passes the same fresh HTTPS, public-DNS, address-pinning, timeout, and redirect-refusal policy as lead delivery.

`approved: true` is an attestation by the authenticated administrator making that request. It is not a durable approval record and does not enforce one-shot use. Operations must limit the feature-flag window and receiver-side deduplication.

The body contains explicit `testPayload: true` and `consumerLeadData: false` markers plus reserved synthetic values under `example.invalid`. Its stable idempotency key is:

```text
external-webhook-test:{clientAccountId}:{requestId}
```

The request id deterministically produces the same body and idempotency key on replay. The synthetic route does not write a lead attempt, a configuration request, or a durable receipt, and it schedules no retry. If an operator repeats the request, SA360 sends the same bytes and key again; the sandbox receiver must deduplicate it. A database row lock keeps activation behind the bounded synthetic POST, so the destination remains disabled throughout the request. The synchronous receipt reports `retryScheduled: false`.

The same HTTP classification applies: `2xx` is only `http_accepted`, ordinary `4xx` is `failed`, and a timeout after send, redirect, `408`, `429`, or `5xx` is `uncertain`. If the transport throws without an HTTP observation, `transportObservationAvailable` is false and `requestLeftSa360` is null instead of claiming the bytes left. `provesCrmCreation` is always false. Logs contain client id, request id, outcome, status, and error class only—not endpoint URLs, bodies, signatures, or secrets.

The allowlist is an operator assertion that a hostname is sandbox-only; hostname membership cannot prove the downstream CRM environment. Follow `docs/operations/external-webhook-pilot.md` and obtain receiver-owner approval before temporarily enabling this capability.

## Team Workspace bridge

The browser does not receive the admin API key. Server actions in `apps/admin-coc/src/app/actions/external-webhook-config.ts` call the configuration API after a live staff capability or Admin C.O.C. session check. `SA360_EXTERNAL_WEBHOOK_CONFIG_BRIDGE_ENABLED` must be the exact string `true`. Unset, blank, `TRUE`, `1`, and `yes` leave the bridge off.

| Action | Permission | Upstream |
| --- | --- | --- |
| `readExternalWebhookDestinationAction` | `team_workspace`, or an administrator | `GET /admin/v1/clients/:clientAccountId/external-webhook` |
| `preflightExternalWebhookDestinationAction` | `team_manager`, or an administrator | `POST .../external-webhook/preflight` |
| `saveExternalWebhookDestinationAction` | `team_manager`, or an administrator | `PUT .../external-webhook` |
| `activateExternalWebhookDestinationAction` | Administrator only | `PUT .../external-webhook/activation` with `enabled: true` |
| `deactivateExternalWebhookDestinationAction` | Administrator only | `PUT .../external-webhook/activation` with `enabled: false` |

`team_workspace` alone and `team_operations` can read. They cannot preflight, save, or activate. An observer, a portal session, and an anonymous or limited staff session are denied. A team manager has no cutover grant for activation. Saving a destination does not enable it, does not change Google Sheets, and does not change a native GHL destination. The bridge does not set `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED`.

Each returned result is `ok`, `code`, `message`, `replayed`, `needsReload`, `status`, and `preflight`. `status` is the safe configuration shape below. `httpAccepted` is HTTP acceptance. `provesCrmCreation` is false. Audit lines record the actor, client id, operation, request id, revision, and result code. They do not record the URL or the signing secret.

Team Workspace UI reads this shape:

```ts
{
  ok: true;
  present: boolean;
  kind: "ghl_inbound" | "external_https" | null;
  authMode: "none" | "hmac_sha256" | null;
  hostname: string | null;
  enabled: boolean;
  revision: number;
  configurationValid: boolean;
  primaryCrmConflict: boolean;
  latestAttempt: {
    state: string;
    outcome: string | null;
    httpStatus: number | null;
    httpAccepted: boolean;
    provesCrmCreation: false;
  } | null;
}
```
