import { readSmsCanaryIsolation } from "@sa360/shared";

import { readDeliveryHealthConfig } from "../delivery-health/config.js";
import { GHL_LEAD_NOTICE_ENABLED_ENV, isGhlLeadNoticeEnabled } from "../ghl-lead-notice/discover.js";
import {
  EXTERNAL_WEBHOOK_NOTICE_DISPATCH_ENABLED_ENV,
  isExternalWebhookNoticeDispatchEnabled,
} from "./notice-discovery.js";
import {
  SMS_NOTIFICATIONS_ENABLED_ENV,
  TWILIO_INBOUND_CALLBACK_URL_ENV,
  TWILIO_RUNTIME_ENVIRONMENT_ENV,
  TWILIO_STATUS_CALLBACK_URL_ENV,
  isSmsNotificationsEnabled,
  publicTwilioInboundCallbackUrl,
  publicTwilioStatusCallbackUrl,
  readTwilioMessagingConfig,
  readTwilioRuntimeEnvironment,
} from "./twilio-programmable-messaging.js";

export const SMS_NOTIFICATION_EVENT_INVENTORY = [
  {
    id: "external_webhook.delivery_accepted",
    channels: ["email", "sms"] as const,
    smsConsent: "external-webhook-sms-v1 or external-webhook-sms-v2",
    deliveryEvidence: "Twilio delivered/read status callback",
    enabledBy: [EXTERNAL_WEBHOOK_NOTICE_DISPATCH_ENABLED_ENV, SMS_NOTIFICATIONS_ENABLED_ENV] as const,
  },
  {
    id: "ghl_lead_received",
    channels: ["sms"] as const,
    smsConsent: "ghl-lead-sms-v1",
    deliveryEvidence: "Twilio delivered/read status callback",
    enabledBy: [GHL_LEAD_NOTICE_ENABLED_ENV, SMS_NOTIFICATIONS_ENABLED_ENV] as const,
  },
  {
    id: "delivery_health.actionable_failure",
    channels: ["email"] as const,
    smsConsent: "not approved for SMS without a new consented use case",
    deliveryEvidence: "Resend provider acceptance only",
    enabledBy: ["SA360_DELIVERY_HEALTH_MONITOR_ENABLED", "SA360_DELIVERY_HEALTH_NOTIFY_ENABLED"] as const,
  },
] as const;

export type TwilioNotificationReadiness = {
  runtimeEnvironment: "live" | "test" | "invalid";
  smsNotificationsEnabled: boolean;
  twilioConfigured: boolean;
  twilioConfigReason: string | null;
  statusCallbackUrl: string | null;
  inboundCallbackUrl: string | null;
  inboundOptOutEnabled: boolean;
  handsetProofEnabled: boolean;
  canaryMode: "off" | "holding" | "ready";
  externalWebhookNoticeDispatchEnabled: boolean;
  ghlLeadNoticeEnabled: boolean;
  deliveryHealthMonitorEnabled: boolean;
  deliveryHealthNotifyEnabled: boolean;
  liveSmsPossible: boolean;
  blockers: string[];
  eventInventory: typeof SMS_NOTIFICATION_EVENT_INVENTORY;
};

export function readTwilioNotificationReadiness(
  env: NodeJS.ProcessEnv = process.env
): TwilioNotificationReadiness {
  const runtime = readTwilioRuntimeEnvironment(env);
  const twilio = readTwilioMessagingConfig(env);
  const smsEnabled = isSmsNotificationsEnabled(env);
  const statusCallbackUrl = publicTwilioStatusCallbackUrl(env[TWILIO_STATUS_CALLBACK_URL_ENV]);
  const inboundCallbackUrl = publicTwilioInboundCallbackUrl(env[TWILIO_INBOUND_CALLBACK_URL_ENV]);
  const deliveryHealth = readDeliveryHealthConfig(env);
  const blockers: string[] = [];

  if (!smsEnabled) blockers.push("sms_flag_off");
  if (!runtime) blockers.push("invalid_runtime_environment");
  if (!twilio.ok) blockers.push(twilio.reason);
  if (!statusCallbackUrl) blockers.push("status_callback_url_missing_or_unsafe");
  if (!inboundCallbackUrl) blockers.push("inbound_callback_url_missing_or_unsafe");
  if (env.SA360_SMS_INBOUND_OPT_OUT_ENABLED?.trim() !== "true") blockers.push("inbound_opt_out_flag_off");

  return {
    runtimeEnvironment: runtime ?? "invalid",
    smsNotificationsEnabled: smsEnabled,
    twilioConfigured: twilio.ok,
    twilioConfigReason: twilio.ok ? null : twilio.reason,
    statusCallbackUrl,
    inboundCallbackUrl,
    inboundOptOutEnabled: env.SA360_SMS_INBOUND_OPT_OUT_ENABLED?.trim() === "true",
    handsetProofEnabled: env.SA360_SMS_HANDSET_PROOF_ENABLED?.trim() === "true",
    canaryMode: readSmsCanaryIsolation(env).mode,
    externalWebhookNoticeDispatchEnabled: isExternalWebhookNoticeDispatchEnabled(env),
    ghlLeadNoticeEnabled: isGhlLeadNoticeEnabled(env),
    deliveryHealthMonitorEnabled: deliveryHealth.monitorEnabled,
    deliveryHealthNotifyEnabled: deliveryHealth.notifyEnabled,
    liveSmsPossible: blockers.length === 0,
    blockers,
    eventInventory: SMS_NOTIFICATION_EVENT_INVENTORY,
  };
}
