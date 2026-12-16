import { normalizeUsZip5, type FunnelViewError } from "@sa360/shared";

import type { ChoiceStepConfig, ContactFieldConfig, ContactStepConfig } from "../config/funnel-config.schema.js";
import type { FunnelContact } from "../types.js";

/** Server-side answer validation. Every value is untrusted browser input. */

export type ZipValidation = { ok: true; zip5: string } | { ok: false; message: string };

export function validateZipAnswer(value: unknown): ZipValidation {
  if (typeof value !== "string") return { ok: false, message: "Enter your 5-digit ZIP code." };
  const zip5 = normalizeUsZip5(value);
  if (!zip5) return { ok: false, message: "Enter a valid 5-digit ZIP code." };
  return { ok: true, zip5 };
}

export type ChoiceValidation = { ok: true; value: string } | { ok: false; message: string };

export function validateChoiceAnswer(step: ChoiceStepConfig, value: unknown): ChoiceValidation {
  if (typeof value !== "string" || value.length > 64) {
    return { ok: false, message: "Choose one of the options." };
  }
  return step.options.some((option) => option.value === value)
    ? { ok: true, value }
    : { ok: false, message: "Choose one of the options." };
}

const NAME_PATTERN = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;
const EMAIL_PATTERN = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?\.[A-Za-z]{2,}$/;

export function normalizeUsPhoneE164(input: string): string | null {
  if (input.length > 40) return null;
  const digits = input.replace(/\D/g, "");
  const national = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) return null;
  return `+1${national}`;
}

const FIELD_MESSAGES: Record<ContactFieldConfig["validation"]["pattern"], string> = {
  name: "Enter a valid name.",
  email: "Enter a valid email address.",
  us_phone: "Enter a valid 10-digit US phone number.",
};

function validateField(
  field: ContactFieldConfig,
  raw: unknown
): { ok: true; value: string } | { ok: false; message: string } {
  const max = field.validation.maxLength ?? field.maxLength;
  const min = field.validation.minLength ?? 1;
  if (typeof raw !== "string") return { ok: false, message: `${field.label} is required.` };
  const value = raw.replace(/\p{C}/gu, "").trim();
  if (value.length < min) return { ok: false, message: `${field.label} is required.` };
  if (value.length > max || raw.length > max * 2) return { ok: false, message: FIELD_MESSAGES[field.validation.pattern] };

  switch (field.validation.pattern) {
    case "name":
      return NAME_PATTERN.test(value) ? { ok: true, value } : { ok: false, message: FIELD_MESSAGES.name };
    case "email": {
      if (value.length > 254 || !EMAIL_PATTERN.test(value)) return { ok: false, message: FIELD_MESSAGES.email };
      return { ok: true, value: value.toLowerCase() };
    }
    case "us_phone": {
      const e164 = normalizeUsPhoneE164(value);
      return e164 ? { ok: true, value: e164 } : { ok: false, message: FIELD_MESSAGES.us_phone };
    }
  }
}

export type ContactValidation =
  | { ok: true; contact: FunnelContact }
  | { ok: false; errors: FunnelViewError[]; values: Record<string, string> };

export function validateContactAnswer(step: ContactStepConfig, input: unknown): ContactValidation {
  const record =
    input && typeof input === "object" && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const errors: FunnelViewError[] = [];
  const normalized: Record<string, string> = {};
  const echoed: Record<string, string> = {};

  for (const field of step.fields) {
    const raw = record[field.name];
    if (typeof raw === "string") echoed[field.name] = raw.replace(/\p{C}/gu, "").slice(0, field.maxLength);
    const result = validateField(field, raw);
    if (result.ok) normalized[field.name] = result.value;
    else errors.push({ field: field.name, message: result.message });
  }
  if (errors.length > 0) return { ok: false, errors, values: echoed };

  return {
    ok: true,
    contact: {
      firstName: normalized.firstName ?? "",
      lastName: normalized.lastName ?? "",
      email: normalized.email ?? "",
      phoneE164: normalized.phone ?? "",
    },
  };
}
