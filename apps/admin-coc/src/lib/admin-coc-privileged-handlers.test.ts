import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isObserverReadServerAction } from "./admin-coc-observer-access.ts";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ACTIONS_DIR = path.join(SRC, "app/actions");
const API_DIR = path.join(SRC, "app/api");

const PUBLIC_PORTAL_ACTIONS = new Set([
  "login.ts",
  "portal-account.ts",
  "portal-login.ts",
  "portal-password-reset.ts",
  "portal-access.ts",
  "portal-invite.ts",
  "portal-register.ts",
]);

/** Separate reviewer gate. Must not accept an Admin C.O.C. session as its login. */
const REVIEWER_LOGIN_ACTIONS = new Set(["meta-reviewer-login.ts"]);

/**
 * Team Workspace actions a live staff permission may call.
 * The permission string must appear in the exported function. admin_coc is not a substitute.
 */
const STAFF_WORKSPACE_ACTIONS = new Map<string, "team_workspace" | "team_manager">([
  ["loadTeamWorkspaceCompanySheetsConfigurationAction", "team_workspace"],
  ["saveTeamWorkspaceCompanySheetsConfigurationRequestAction", "team_manager"],
  ["loadTeamWorkspaceGhlConfigurationAction", "team_workspace"],
  ["saveTeamWorkspaceGhlConfigurationRequestAction", "team_manager"],
  ["submitSourceCampaignRequestAction", "team_manager"],
  ["rejectSourceCampaignRequestAction", "team_manager"],
  ["createGuidedClientAction", "team_manager"],
  ["updateGuidedClientAction", "team_manager"],
  ["saveGuidedSetupAction", "team_manager"],
  ["readExternalWebhookDestinationAction", "team_workspace"],
  ["preflightExternalWebhookDestinationAction", "team_manager"],
  ["saveExternalWebhookDestinationAction", "team_manager"],
  ["loadStaffClientSearchIndexAction", "team_workspace"],
  ["readClientCampaignAction", "team_workspace"],
  ["createClientCampaignAction", "team_manager"],
  ["updateClientCampaignAction", "team_manager"],
  ["saveClientCampaignBindingsAction", "team_manager"],
  ["saveClientCampaignDestinationAction", "team_manager"],
]);

const PUBLIC_BFF_PREFIXES = ["client-portal/", "front-office/", "health/"];

function listFiles(dir: string, suffix: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, suffix));
    else if (entry.name.endsWith(suffix)) out.push(full);
  }
  return out.sort();
}

test("privileged Admin C.O.C. server actions call requireAdminCocSession", () => {
  const files = fs.readdirSync(ACTIONS_DIR).filter(
    (name) => name.endsWith(".ts") && !name.endsWith(".test.ts")
  );
  const privileged = files.filter(
    (name) => !PUBLIC_PORTAL_ACTIONS.has(name) && !REVIEWER_LOGIN_ACTIONS.has(name)
  );
  assert.ok(privileged.length >= 15, "expected operator action modules");
  for (const name of privileged) {
    const src = fs.readFileSync(path.join(ACTIONS_DIR, name), "utf8");
    if (name === "meta-review.ts") {
      assert.match(src, /from ["']@\/lib\/admin-coc-session-guard["']/);
      assert.match(src, /requireMetaReviewReadSession/);
      assert.match(src, /denyMetaReviewerMutation/);
      const chunks = src.split(/(?=^export async function )/m).slice(1);
      for (const chunk of chunks) {
        const fn = chunk.match(/^export async function (\w+)/)?.[1] ?? "";
        if (fn === "subscribeMetaReviewLeadgenAction") {
          assert.match(chunk, /await denyMetaReviewerMutation\(\);/);
          assert.match(chunk, /await requireAdminCocSession\(\);/);
          assert.match(chunk, /await requireAdminCocAdminSession\(\);/);
        } else {
          assert.match(chunk, /await requireMetaReviewReadSession\(\);/, fn);
          assert.equal(chunk.includes("requireAdminCocAdminSession"), false, fn);
        }
      }
      continue;
    }
    if (name === "team-management.ts") {
      assert.match(src, /from ["']@\/lib\/admin-coc-session-guard["']/);
      assert.doesNotMatch(src, /SA360_ADMIN_API_KEY|ADMIN_API_KEY|x-sa360-admin-key|NEXT_PUBLIC_|STAFF_ENROLLMENT_ISSUER/);
      const chunks = src.split(/(?=^export async function )/m).slice(1);
      assert.ok(chunks.length >= 5, "team management actions");
      for (const chunk of chunks) {
        const fn = chunk.match(/^export async function (\w+)/)?.[1] ?? "";
        assert.match(chunk, /await requireStaffAdministrator\(\);/, fn);
        assert.equal(chunk.includes("requireAdminCocSession"), false, fn);
      }
      continue;
    }
    assert.match(
      src,
      /from ["']@\/lib\/admin-coc-session-guard["']/,
      `${name} must import the shared session guard`
    );
    const chunks = src.split(/(?=^export async function )/m).slice(1);
    assert.ok(chunks.length > 0, `${name}: expected exported actions`);
    for (const chunk of chunks) {
      const fn = chunk.match(/^export async function (\w+)/)?.[1] ?? "";
      const delegated = STAFF_WORKSPACE_ACTIONS.get(fn);
      if (delegated) {
        assert.match(chunk, new RegExp(`await requireStaffWorkspacePermission\\("${delegated}"\\);`), fn);
        assert.equal(chunk.includes("admin_coc"), false, fn);
        continue;
      }
      assert.match(chunk, /await requireAdminCoc(?:Read)?Session\(\);|await requireAdminCocSession\(\);/, `${name}:${fn}`);
      if (isObserverReadServerAction(fn)) {
        assert.match(chunk, /await requireAdminCocReadSession\(\);/, `${fn} is an observer read`);
        assert.equal(chunk.includes("requireAdminCocAdminSession"), false, `${fn} must not be admin-only`);
      } else {
        assert.match(
          chunk,
          /await requireAdminCocAdminSession\(\);/,
          `${fn} must require an ADMIN session`
        );
      }
    }
  }

  for (const name of PUBLIC_PORTAL_ACTIONS) {
    const src = fs.readFileSync(path.join(ACTIONS_DIR, name), "utf8");
    assert.doesNotMatch(
      src,
      /requireAdminCocSession/,
      `${name} must stay outside the Admin C.O.C. session domain`
    );
  }

  for (const name of REVIEWER_LOGIN_ACTIONS) {
    const src = fs.readFileSync(path.join(ACTIONS_DIR, name), "utf8");
    assert.doesNotMatch(src, /requireAdminCocSession/);
    assert.doesNotMatch(src, /SA360_ADMIN_API_KEY|ADMIN_API_KEY|x-sa360-admin-key/);
    assert.match(src, /redirect\("\/meta-review"\)/);
    assert.doesNotMatch(src, /formData\.get\("next"\)/);
    assert.doesNotMatch(src, /console\.(log|info|debug|warn|error)/);
  }
});

test("privileged Admin C.O.C. BFF routes check the signed session", () => {
  // Normalize to POSIX separators so the public-prefix allowlist matches on Windows too.
  const files = listFiles(API_DIR, "route.ts").map((full) =>
    path.relative(API_DIR, full).split(path.sep).join("/")
  );
  const privileged = files.filter(
    (rel) => !PUBLIC_BFF_PREFIXES.some((prefix) => rel.startsWith(prefix))
  );
  assert.ok(privileged.length >= 20, "expected operator BFF routes");
  for (const rel of privileged) {
    const src = fs.readFileSync(path.join(API_DIR, rel), "utf8");
    assert.match(
      src,
      /unauthorizedAdminCocBffResponse/,
      `${rel} must call unauthorizedAdminCocBffResponse`
    );
    const methods = src.match(/^export async function (GET|POST|PUT|PATCH|DELETE)/gm) ?? [];
    const guards = src.match(/unauthorizedAdminCocBffResponse\([^)]*\)/g) ?? [];
    assert.ok(
      guards.length >= methods.length,
      `${rel}: every HTTP handler must check the admin session`
    );
  }

  for (const rel of files.filter((rel) =>
    PUBLIC_BFF_PREFIXES.some((prefix) => rel.startsWith(prefix))
  )) {
    const src = fs.readFileSync(path.join(API_DIR, rel), "utf8");
    assert.doesNotMatch(
      src,
      /unauthorizedAdminCocBffResponse/,
      `${rel} must not use Admin C.O.C. session (portal / Front Office / health)`
    );
  }
});
