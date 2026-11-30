import assert from "node:assert/strict";
import test from "node:test";

import {
  SMS_NOTIFICATION_EVENT_INVENTORY,
  readTwilioNotificationReadiness,
} from "./notification-readiness.js";

const ACCOUNT = `AC${"a".repeat(32)}`;
const SERVICE = `MG${"b".repeat(32)}`;
const TOKEN = "c".repeat(32);
const STATUS_URL = "https://hooks.example.com/integrations/twilio/external-webhook-notice/status";
const INBOUND_URL = "https://hooks.example.com/integrations/twilio/external-webhook-notice/inbound";

test("Twilio readiness distinguishes live mode from test mode without exposing credentials", () => {
  const ready = readTwilioNotificationReadiness({
    SA360_SMS_NOTIFICATIONS_ENABLED: "true",
    SA360_TWILIO_ACCOUNT_SID: ACCOUNT,
    SA360_TWILIO_AUTH_TOKEN: TOKEN,
    SA360_TWILIO_MESSAGING_SERVICE_SID: SERVICE,
    SA360_TWILIO_STATUS_CALLBACK_URL: STATUS_URL,
    SA360_TWILIO_INBOUND_CALLBACK_URL: INBOUND_URL,
    SA360_TWILIO_RUNTIME_ENVIRONMENT: "test",
    SA360_SMS_INBOUND_OPT_OUT_ENABLED: "true",
    SA360_EXTERNAL_WEBHOOK_NOTICE_DISPATCH_ENABLED: "true",
    SA360_GHL_LEAD_NOTICE_ENABLED: "true",
    SA360_DELIVERY_HEALTH_MONITOR_ENABLED: "true",
    SA360_DELIVERY_HEALTH_NOTIFY_ENABLED: "true",
  });

  assert.equal(ready.runtimeEnvironment, "test");
  assert.equal(ready.liveSmsPossible, true);
  assert.equal(ready.twilioConfigured, true);
  assert.deepEqual(ready.blockers, []);
  assert.equal(JSON.stringify(ready).includes(TOKEN), false);
  assert.equal(ready.externalWebhookNoticeDispatchEnabled, true);
  assert.equal(ready.ghlLeadNoticeEnabled, true);
  assert.equal(ready.deliveryHealthMonitorEnabled, true);
  assert.equal(ready.deliveryHealthNotifyEnabled, true);
});

test("readiness fails closed for missing credentials, unsafe callbacks, and ambiguous runtime", () => {
  const report = readTwilioNotificationReadiness({
    SA360_SMS_NOTIFICATIONS_ENABLED: "true",
    SA360_TWILIO_RUNTIME_ENVIRONMENT: "sandbox",
    SA360_TWILIO_STATUS_CALLBACK_URL: "https://hooks.example.com/admin/status",
    SA360_TWILIO_INBOUND_CALLBACK_URL: "http://127.0.0.1/inbound",
  });

  assert.equal(report.runtimeEnvironment, "invalid");
  assert.equal(report.liveSmsPossible, false);
  assert.equal(report.twilioConfigured, false);
  assert.equal(report.twilioConfigReason, "invalid_runtime_environment");
  assert.ok(report.blockers.includes("invalid_runtime_environment"));
  assert.ok(report.blockers.includes("status_callback_url_missing_or_unsafe"));
  assert.ok(report.blockers.includes("inbound_callback_url_missing_or_unsafe"));
  assert.ok(report.blockers.includes("inbound_opt_out_flag_off"));
});

test("event inventory keeps unapproved delivery-health failures off SMS", () => {
  const deliveryHealth = SMS_NOTIFICATION_EVENT_INVENTORY.find(
    (event) => event.id === "delivery_health.actionable_failure"
  );
  assert.ok(deliveryHealth);
  assert.deepEqual(deliveryHealth.channels, ["email"]);
  assert.match(deliveryHealth.smsConsent, /not approved/);
});
