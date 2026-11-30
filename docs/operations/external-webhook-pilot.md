# External webhook internal pilot

This runbook prepares one external webhook client without activating delivery or sending a consumer lead. It preserves the destination, administrator, primary-CRM, global runtime, and worker gates described in `docs/architecture/external-webhook-delivery.md`.

## Verified source state

Source inspection at `7d7dcc8e` confirms that encrypted destination configuration, HTTPS/SSRF validation, DNS pinning, redirect refusal, frozen mapped payloads, stable lead idempotency keys, bounded transport retries, and conservative HTTP receipts are implemented. All outbound paths remain fail-closed unless their exact-string feature flags are `true`.

The repository does not contain a client seed, slug, or registry entry named `external_webhook_pilot`. Runtime destination rows, deployed environment flags, receiver ownership, and delivery receipts are not source-controlled. Therefore this change does **not** establish that a receiver exists, that a destination is active, or that any live delivery has occurred. Verify those facts read-only in the target environment before requesting activation.

## Receiver contracts

### Lead delivery

The lead contract is `sa360.external_webhook.lead.v1`. The receiver gets the frozen canonical JSON and the headers documented in `docs/architecture/external-webhook-delivery.md`. It must:

1. Require HTTPS and retain its own request logs by `X-SA360-Idempotency-Key`.
2. Verify `X-SA360-Signature` over the raw body when HMAC is configured.
3. Deduplicate before downstream writes.
4. Return `2xx` only when the HTTP request is accepted for processing.
5. Never treat its `2xx` as proof that a CRM contact, note, workflow, or enrollment was created.
6. Expose a separate downstream-CRM receipt if the operator needs proof of contact creation.

SA360 records `http_accepted` for `2xx`, `failed` for ordinary `4xx`, and `uncertain` for a timeout after send, redirect, `408`, `429`, or `5xx`. Only a failure proven to occur before bytes leave SA360 is retried, at most three total claims.

### Synthetic receiver test

`POST /admin/v1/clients/:clientAccountId/external-webhook/test-payload` sends contract `sa360.external_webhook.test.v1`. It is independent of live delivery and is disabled unless:

- `SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED=true`;
- the saved destination is disabled;
- its exact hostname appears in `SA360_EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS`;
- the request is authenticated with the admin key;
- the JSON body contains a fresh UUID `requestId`, the current positive `expectedRevision`, and `approved: true`.

`approved: true` records only the authenticated administrator's attestation on that request. It is not a durable approval record or a one-shot token. Keep the test flag window short and review receiver-side idempotency before every approved call.

The payload contains no consumer lead data. `docs/operations/external-webhook-synthetic-payload.json` is the representative body. Runtime values replace the example client, request, idempotency, kind, and revision.

The request uses a stable key:

```text
external-webhook-test:{clientAccountId}:{requestId}
```

Repeating the same request sends the same bytes and idempotency key. The sandbox receiver must deduplicate it. SA360 does not store a synthetic lead attempt, configuration request, or durable synthetic receipt. Activation is held behind the bounded test request so the destination remains disabled during the POST. The synchronous receipt includes `outcome`, `httpStatus`, `requestLeftSa360`, `transportObservationAvailable`, `httpAccepted`, `proves`, `doesNotProve`, `retryScheduled: false`, and `provesCrmCreation: false`; `requestLeftSa360` is null when no transport observation exists.

If another configuration or test operation holds the client lock, the route fails closed with `409 destination_busy` before sending. The operator must confirm the first operation completed before deciding whether to submit another approved request.

The sandbox-host allowlist is an operational assertion that the receiver is non-production. Approval must verify that separately; SA360 cannot infer a downstream CRM's environment from DNS.

## Configuration checklist

- [ ] Resolve the exact `clientAccountId`; do not infer it from a display name.
- [ ] Confirm the campaign routes to that client through the existing campaign/source association and produces `routing_matched`.
- [ ] Confirm no live native GHL destination is armed for the client.
- [ ] Choose `ghl_inbound` with `authMode: none`, or `external_https` with optional `hmac_sha256`.
- [ ] Confirm the receiver handles `sa360.external_webhook.lead.v1` and deduplicates by the supplied key.
- [ ] Confirm field mapping: v3 canonical by default; a published funnel map wins over a published shared map when the existing company-Sheets campaign mapping is available.
- [ ] Confirm the canonical birthday comes from `dobAge.dateOfBirth`, not a display-formatted mapped cell.
- [ ] Provision `SA360_EXTERNAL_WEBHOOK_CREDENTIAL_KEY` through the approved secret store.
- [ ] Save the destination and verify it remains disabled.
- [ ] Run preflight; require public HTTPS DNS, valid auth configuration, matching revision, credentials ready, and no primary-CRM conflict.
- [ ] Configure a sandbox receiver host in `SA360_EXTERNAL_WEBHOOK_TEST_ALLOWED_HOSTS`.
- [ ] Keep `SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED` off until the one-time synthetic test is approved.
- [ ] Keep `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` off on API and worker during receiver verification.
- [ ] Confirm `ADMIN_API_KEY`, `SA360_API_INTERNAL_URL`, Redis, and the external-webhook worker path are ready without changing them.
- [ ] Decide whether delivery notifications remain off; they are a separate approval path.

## Internal approval sequence

1. **Read-only identity check.** Locate the client through approved admin tooling. Record the exact client id and campaign/source association. If the named `external_webhook_pilot` client cannot be resolved, stop.
2. **Read-only state check.** `GET /admin/v1/clients/:clientAccountId/external-webhook`. Record only hostname, kind, auth mode, revision, enabled state, readiness blockers, and the latest redacted attempt summary.
3. **Receiver owner approval.** Obtain written confirmation of sandbox ownership, expected auth mode, dedupe behavior, and how the receiver exposes downstream CRM creation separately from HTTP acceptance.
4. **Save disabled.** Preflight the proposed URL and credentials, then save with a unique request id and current revision. Confirm `enabled: false`. Saving is a configuration write but does not POST.
5. **Security review.** Confirm public HTTPS resolution, no redirect, exact sandbox hostname allowlisting, write-only credential handling, and no live GHL primary-CRM conflict.
6. **Synthetic-test approval.** A human administrator approves a single synthetic POST as an operational procedure; the API does not persist or consume a one-shot approval. Temporarily enable only `SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED`; do not enable live delivery.
7. **Send one synthetic payload.** Call the test-payload route once with `approved: true`. Capture the redacted SA360 receipt and receiver log keyed by the test idempotency key. A `2xx` proves only receiver HTTP acceptance.
8. **Disable test capability.** Restore `SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED` to unset/off and remove the sandbox hostname from the allowlist if no further tests are approved.
9. **Downstream verification.** The receiver owner confirms whether its sandbox CRM action occurred using its own receipt. Do not rewrite SA360's `http_accepted` as CRM success.
10. **Activation approval.** A human reviews campaign isolation, mapping, synthetic evidence, rollback ownership, and notification settings. Without explicit approval, stop with the destination disabled.
11. **Activate destination.** An administrator enables the saved destination at the expected revision. Re-read status. This still does not open a socket.
12. **Runtime approval.** In a separate controlled change, set `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED=true` on API and worker only after activation approval. Confirm the worker internal URL and recovery schedule.
13. **First-live-lead approval.** Approve one non-sensitive controlled lead through the normal source. Do not manually invoke internal delivery routes or reuse consumer PII as a test payload.
14. **Receipt review.** Compare SA360 HTTP acceptance, receiver idempotency logs, and the receiver's downstream CRM receipt. Only the receiver's downstream evidence may establish contact creation.

Steps 10–14 are intentionally not performed by this implementation PR.

## Readiness response

The safe configuration `GET` now includes:

- `configurationReady`;
- `deliveryRuntimeEnabled`;
- `staticDeliveryGatesReady` (not proof of decryptability, current DNS safety, receiver acceptance, or CRM creation);
- `preflightRequiredBeforeActivation`;
- explicit blockers;
- test-payload implementation, environment, and hostname-allowlist state.

The response contains no endpoint path, query, signing secret, consumer payload, or credential ciphertext.

## Rollback

1. Set `SA360_EXTERNAL_WEBHOOK_DELIVERY_ENABLED` and `SA360_EXTERNAL_WEBHOOK_TEST_PAYLOAD_ENABLED` to unset/off.
2. Disable the client destination through the existing activation endpoint with the current revision.
3. Confirm recovery no longer enqueues the disabled destination and no test host remains allowlisted.
4. Preserve attempts and receipts for audit; do not delete or rewrite them.
5. Restore the prior primary-CRM destination only through its existing cutover and approval flow.
6. If code rollback is required, revert this PR. No migration or data rollback is required.

## Hold conditions

Hold the pilot if the client identity is unresolved, the receiver is not independently verified, DNS includes a blocked address, a redirect is observed, credentials are unavailable, revisions differ, native GHL is live, the destination is already enabled during synthetic testing, field mapping is unapproved, or downstream acceptance semantics are ambiguous.
