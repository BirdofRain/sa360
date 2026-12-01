# Twilio SMS notification readiness

This runbook covers the existing SA360 SMS notification programs only. It does
not enable messaging, send a live SMS, change Twilio settings, or authorize a
new use case. The Life Agent Launch toll-free number is approved, but that
approval does not permit unrelated SMS content.

## Event inventory

| Event | Channel | Recipient authority | Delivery evidence |
| --- | --- | --- | --- |
| `external_webhook.delivery_accepted` | email and SMS | `external-webhook-sms-v1` or `external-webhook-sms-v2` on `ClientDeliveryNotificationPreference` | Twilio `delivered` or `read` status callback; provider acceptance is only `provider_accepted`. |
| `ghl_lead_received` | SMS | `ghl-lead-sms-v1` on `ClientDeliveryNotificationPreference` | Twilio `delivered` or `read` status callback; provider acceptance is only `provider_accepted`. |
| `delivery_health.actionable_failure` | email only | `SA360_DELIVERY_HEALTH_NOTIFY_RECIPIENTS` internal mailbox list | Resend provider acceptance. SMS is not approved for this use case without new consent copy and review. |

## Environment checklist

Set values on the API and worker processes that own the matching routes and
queues. All flags require the exact string `true`; unset, `TRUE`, `1`, and
`yes` are off.

| Variable | Required for live SMS | Notes |
| --- | --- | --- |
| `SA360_TWILIO_RUNTIME_ENVIRONMENT` | recommended | `live` or `test`. Empty reads as `live`; any other value fails Twilio config closed. |
| `SA360_TWILIO_ACCOUNT_SID` | yes | Account SID for the approved Messaging Service. |
| `SA360_TWILIO_AUTH_TOKEN` | yes | Signature and API token. Never log or paste it. |
| `SA360_TWILIO_MESSAGING_SERVICE_SID` | yes | Dedicated LAL delivery-notification Messaging Service. |
| `SA360_TWILIO_SMS_FROM` | optional | `+18884095462` only if Twilio requires an explicit sender; otherwise let the Messaging Service choose. |
| `SA360_TWILIO_STATUS_CALLBACK_URL` | yes | Public HTTPS URL ending at `/integrations/twilio/external-webhook-notice/status`; no query string, userinfo, loopback, private, or `/admin` path. |
| `SA360_TWILIO_INBOUND_CALLBACK_URL` | yes | Public HTTPS URL ending at `/integrations/twilio/external-webhook-notice/inbound`; same URL safety rules. |
| `SA360_SMS_INBOUND_OPT_OUT_ENABLED` | yes | Required before live SMS so STOP is persisted. START is ignored and does not clear STOP. |
| `SA360_SMS_NOTIFICATIONS_ENABLED` | yes | Global SMS kill switch. Leave unset until canary execution is approved. |
| `SA360_EXTERNAL_WEBHOOK_NOTICE_DISPATCH_ENABLED` | only for external-webhook notices | Enables discovery/dispatch for external webhook notices. |
| `SA360_GHL_LEAD_NOTICE_ENABLED` | only for GHL lead notices | Enables discovery/dispatch for GHL lead-received notices. |
| `SA360_SMS_CANARY_ENABLED`, `SA360_SMS_CANARY_CLIENT_ACCOUNT_ID`, `SA360_SMS_CANARY_ATTEMPT_ID`, `SA360_SMS_CANARY_RECIPIENT_E164` | canary only | Any partial canary config blocks global notice discovery and worker drains. |

## Twilio console configuration

1. Use the approved toll-free sender `+18884095462` in a dedicated Messaging
   Service named `SA360 Delivery Notifications`.
2. Do not add Synthflow voice numbers or unrelated senders to that service.
3. Configure the Messaging Service status callback as HTTP `POST` to the exact
   `SA360_TWILIO_STATUS_CALLBACK_URL`.
4. Configure inbound messages or advanced opt-out webhook as HTTP `POST` to the
   exact `SA360_TWILIO_INBOUND_CALLBACK_URL`.
5. Enable Twilio Advanced Opt-Out for STOP, STOPALL, UNSUBSCRIBE, CANCEL, END,
   QUIT, HELP, and START handling. SA360 still persists STOP from the inbound
   webhook and from provider code `21610`; START does not clear a stored STOP.
6. Confirm the public Privacy Policy and Terms URLs used by opt-in copy are live.
7. Leave production flags unset until a reviewer approves the canary.

## Test-message procedure

Do not use this to send an unapproved customer message.

1. Create or choose one test client with a verified E.164 recipient controlled
   by the reviewer.
2. Record the correct consent version for the event being tested:
   `external-webhook-sms-v2` for `external_webhook.delivery_accepted`, or
   `ghl-lead-sms-v1` for `ghl_lead_received`.
3. Set all canary variables for that one client, attempt, and recipient.
4. Set `SA360_SMS_NOTIFICATIONS_ENABLED=true` only for the canary process.
5. Trigger only `POST /admin/v1/external-webhook-notice/internal/sms-canary` for
   external-webhook canary testing. It sends at most one SMS, sends no email,
   and does not scan history.
6. Verify the receipt is `provider_accepted` after the create call, then `sent`
   only after a signed Twilio callback with `MessageStatus=delivered` or `read`.
7. Send STOP from the test handset and verify future pending SMS receipts for
   that phone become `suppressed`.
8. Unset the canary variables and SMS flag after the test.

## Canary plan

- Canary first with `SA360_TWILIO_RUNTIME_ENVIRONMENT=test` in non-production or
  with Twilio test credentials.
- Canary once in staging with the live Messaging Service only after the callback
  URLs are reachable and signed callbacks pass.
- Canary once in production only after a human approves the exact recipient,
  event, message body, and rollback window.
- Do not enable customer-wide discovery in the same deploy or restart as the
  canary. Review receipts and STOP behavior first.

## Rollback

Unset `SA360_SMS_NOTIFICATIONS_ENABLED`, `SA360_EXTERNAL_WEBHOOK_NOTICE_DISPATCH_ENABLED`,
`SA360_GHL_LEAD_NOTICE_ENABLED`, and all `SA360_SMS_CANARY_*` variables, then
restart the API and worker. Pending receipts remain as audit rows. Already
accepted provider messages cannot be recalled; rely on signed callbacks and
STOP suppression for subsequent state.
