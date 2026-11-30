import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertExplicitTestDatabaseTarget,
  isNodeTestRuntime,
  preflightSprintTestDatabase,
  resolveLockedTestDatabaseUrl,
} from "./safe-test-database-url.js";

const DEV = "postgresql://sa360:secret@127.0.0.1:5432/sa360";
const TEST_DB = "postgresql://sa360:secret@127.0.0.1:5432/sa360_test";
const OTHER_TEST = "postgresql://sa360:secret@127.0.0.1:5432/sa360_other_test";
const REMOTE =
  "postgresql://doadmin:secret@sa360-postgres-do-user-example.db.ondigitalocean.com:25060/defaultdb";
const SERVER_ARGV = ["/usr/bin/node", "src/server.ts"] as const;
const WORKER_ARGV = ["/usr/bin/node", "/tmp/source-funnel-operator-settings.integration.test.mjs"] as const;

test("a Node test worker with NODE_ENV=development is still a test runtime", () => {
  assert.equal(
    isNodeTestRuntime(
      { NODE_ENV: "development", NODE_TEST_CONTEXT: "child-v8" },
      WORKER_ARGV,
      []
    ),
    true
  );
  assert.equal(
    isNodeTestRuntime({ NODE_ENV: "development" }, SERVER_ARGV, []),
    false
  );
});

test("write tests fail closed when the database target is missing or ambiguous", () => {
  assert.deepEqual(
    assertExplicitTestDatabaseTarget({
      SA360_TEST_DATABASE_URL: TEST_DB,
      DATABASE_URL: TEST_DB,
    }),
    { host: "127.0.0.1", port: "5432", database: "sa360_test" }
  );
  assert.throws(
    () =>
      assertExplicitTestDatabaseTarget({
        SA360_TEST_DATABASE_URL: "",
        DATABASE_URL: TEST_DB,
      }),
    /DATABASE_URL is not an acceptable substitute/
  );
  assert.throws(
    () =>
      assertExplicitTestDatabaseTarget({
        SA360_TEST_DATABASE_URL: TEST_DB,
        DATABASE_URL: DEV,
      }),
    /ambiguous/
  );
  assert.throws(
    () =>
      assertExplicitTestDatabaseTarget({
        SA360_TEST_DATABASE_URL: TEST_DB,
        DATABASE_URL: OTHER_TEST,
      }),
    /sa360_other_test/
  );
  const message = (() => {
    try {
      assertExplicitTestDatabaseTarget({
        SA360_TEST_DATABASE_URL: TEST_DB,
        DATABASE_URL: REMOTE,
      });
      return "";
    } catch (error) {
      return error instanceof Error ? error.message : "";
    }
  })();
  assert.match(message, /ambiguous/);
  assert.equal(message.includes("secret"), false);
  assert.equal(message.includes("doadmin"), false);
});

test("importing the shared Prisma client in a test worker rejects the dev split", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "sa360-db-preflight-"));
  const worker = path.join(dir, "worker.test.mjs");
  const dbModule = path.join(path.dirname(fileURLToPath(import.meta.url)), "db.ts");
  writeFileSync(
    worker,
    `import ${JSON.stringify(dbModule)};\nimport test from "node:test";\ntest("noop", () => {});\n`
  );
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.NODE_CHANNEL_FD;
  childEnv.NODE_ENV = "development";
  childEnv.DATABASE_URL = DEV;
  childEnv.SA360_TEST_DATABASE_URL = TEST_DB;
  const result = spawnSync(process.execPath, ["--import", "tsx/esm", "--test", worker], {
    cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
    encoding: "utf8",
    env: childEnv,
  });
  const redacted = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.replace(
    /postgres(?:ql)?:[^\s'")]+/gi,
    "[redacted-url]"
  );
  assert.notEqual(result.status, 0);
  assert.match(redacted, /ambiguous/);
  assert.equal(redacted.includes("secret"), false);
  assert.equal(redacted.includes("sa360password"), false);
});

test("the dev/test split does not authorize Prisma inside a test worker", () => {
  const env = {
    NODE_ENV: "development",
    NODE_TEST_CONTEXT: "child-v8",
    DATABASE_URL: DEV,
    SA360_TEST_DATABASE_URL: TEST_DB,
  };
  assert.throws(
    () => resolveLockedTestDatabaseUrl(env, WORKER_ARGV, []),
    /ambiguous/
  );
  let message = "";
  try {
    resolveLockedTestDatabaseUrl(env, WORKER_ARGV, []);
  } catch (error) {
    message = error instanceof Error ? error.message : "";
  }
  assert.equal(message.includes("secret"), false);
});

test("after the lock, a test worker uses the explicit test database", () => {
  const selected = resolveLockedTestDatabaseUrl(
    {
      NODE_ENV: "development",
      NODE_TEST_CONTEXT: "child-v8",
      DATABASE_URL: TEST_DB,
      SA360_TEST_DATABASE_URL: TEST_DB,
    },
    WORKER_ARGV,
    []
  );
  assert.equal(selected, TEST_DB);
});

test("a non-test process keeps the dev DATABASE_URL", () => {
  assert.equal(
    resolveLockedTestDatabaseUrl(
      {
        NODE_ENV: "development",
        DATABASE_URL: DEV,
        SA360_TEST_DATABASE_URL: TEST_DB,
      },
      SERVER_ARGV,
      []
    ),
    DEV
  );
});

test("sprint preflight accepts the documented local split and rejects remote or ambiguous targets", () => {
  const split = preflightSprintTestDatabase({
    SA360_TEST_DATABASE_URL: TEST_DB,
    DATABASE_URL: DEV,
  });
  assert.equal(split.ok, true);
  assert.equal(split.status, "expected_local_dev_split");
  assert.equal(split.testTarget?.database, "sa360_test");
  assert.equal(split.databaseUrlTarget?.database, "sa360");
  assert.equal(JSON.stringify(split).includes("secret"), false);

  const aligned = preflightSprintTestDatabase({
    SA360_TEST_DATABASE_URL: TEST_DB,
    DATABASE_URL: TEST_DB,
  });
  assert.equal(aligned.status, "aligned");

  const remote = preflightSprintTestDatabase({
    SA360_TEST_DATABASE_URL: TEST_DB,
    DATABASE_URL: REMOTE,
  });
  assert.equal(remote.ok, false);
  assert.equal(remote.status, "remote_or_unsafe_database_url");
  assert.equal(JSON.stringify(remote).includes("secret"), false);
  assert.equal(JSON.stringify(remote).includes("ondigitalocean"), false);

  const ambiguous = preflightSprintTestDatabase({
    SA360_TEST_DATABASE_URL: TEST_DB,
    DATABASE_URL: OTHER_TEST,
  });
  assert.equal(ambiguous.ok, false);
  assert.equal(ambiguous.status, "ambiguous_test_targets");

  const missing = preflightSprintTestDatabase({
    SA360_TEST_DATABASE_URL: "",
    DATABASE_URL: DEV,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, "missing_explicit");
});
