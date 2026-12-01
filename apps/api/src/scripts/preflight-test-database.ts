/**
 * Sprint test-database preflight. Prints host, port, and database name only.
 * Exit 0 when SA360_TEST_DATABASE_URL is a localhost database whose name
 * contains "test" and DATABASE_URL is unset, aligned, or the documented local
 * dev database. Exit 1 otherwise. Does not open a connection.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

import dotenv from "dotenv";

import { preflightSprintTestDatabase } from "../lib/safe-test-database-url.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
dotenv.config({ path: path.join(repoRoot, ".env") });

const result = preflightSprintTestDatabase();
process.stdout.write(
  `${JSON.stringify(
    {
      ok: result.ok,
      status: result.status,
      message: result.message,
      testTarget: result.testTarget ?? null,
      databaseUrlTarget: result.databaseUrlTarget ?? null,
    },
    null,
    2
  )}\n`
);
process.exitCode = result.ok ? 0 : 1;
