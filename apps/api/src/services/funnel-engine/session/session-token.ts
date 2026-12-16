import { createHash, randomBytes } from "node:crypto";

/** 128-bit random token, base64url (22 chars). Anything outside this shape is rejected before lookup. */
export const SESSION_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22,64}$/;

export type MintedSession = { token: string; tokenHash: string; sessionId: string };

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function mintSession(): MintedSession {
  const token = randomBytes(16).toString("base64url");
  return {
    token,
    tokenHash: hashSessionToken(token),
    // The id is independent of the token so logs and payloads never carry the secret.
    sessionId: `fs_${randomBytes(9).toString("base64url")}`,
  };
}

export function isWellFormedSessionToken(value: unknown): value is string {
  return typeof value === "string" && SESSION_TOKEN_PATTERN.test(value);
}
