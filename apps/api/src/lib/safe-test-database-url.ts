/**
 * Positive-allowlist guard for Prisma-backed automated tests.
 * Never logs credentials. NODE_ENV=test alone is not sufficient.
 */

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export type SafeTestDatabaseUrlIdentity = {
  protocol: string;
  host: string;
  port: string;
  database: string;
  sanitized: string;
};

export function parseSafeTestDatabaseUrlIdentity(
  databaseUrl: string
): SafeTestDatabaseUrlIdentity {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("SA360_TEST_DATABASE_URL is not a valid URL");
  }

  const protocol = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (protocol !== "postgres" && protocol !== "postgresql") {
    throw new Error(
      `SA360_TEST_DATABASE_URL protocol must be postgres/postgresql (got ${protocol || "empty"})`
    );
  }

  // WHATWG URL may keep brackets on IPv6 hostnames (e.g. "[::1]").
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      `SA360_TEST_DATABASE_URL host must be localhost/127.0.0.1/::1 (got ${host || "empty"}). ` +
        "Remote hosts including *.db.ondigitalocean.com are rejected."
    );
  }

  const database = decodeURIComponent(parsed.pathname.replace(/^\//, "").trim());
  if (!database) {
    throw new Error("SA360_TEST_DATABASE_URL database name is required");
  }
  if (!/test/i.test(database)) {
    throw new Error(
      `SA360_TEST_DATABASE_URL database name must identify a test-only database ` +
        `(expected name containing "test", got ${database})`
    );
  }

  const port = parsed.port || "5432";
  const user = decodeURIComponent(parsed.username || "unknown");
  return {
    protocol,
    host,
    port,
    database,
    sanitized: `postgres://${user}@${host}:${port}/${database}`,
  };
}

/** Validate and return a trimmed safe local test database URL. */
export function assertSafeTestDatabaseUrl(
  databaseUrl: string | undefined | null
): string {
  const trimmed = typeof databaseUrl === "string" ? databaseUrl.trim() : "";
  if (!trimmed) {
    throw new Error(
      "SA360_TEST_DATABASE_URL is required for Prisma-backed tests. " +
        "Root/general DATABASE_URL is never used. " +
        "Example: postgresql://sa360@127.0.0.1:5432/sa360_test"
    );
  }
  parseSafeTestDatabaseUrlIdentity(trimmed);
  return trimmed;
}

/**
 * Install test DB authorization for the test runtime.
 * - Never loads root .env
 * - Clears ambient/general DATABASE_URL
 * - Only SA360_TEST_DATABASE_URL (validated) may authorize DATABASE_URL
 */
export function installTestDatabaseUrlLock(): {
  authorized: boolean;
  sanitized?: string;
} {
  const explicit = process.env.SA360_TEST_DATABASE_URL?.trim() || "";

  // Discard ambient/general DATABASE_URL (including values from a developer shell
  // or root .env). Mutation tests must not inherit production targets.
  delete process.env.DATABASE_URL;

  if (!explicit) {
    return { authorized: false };
  }

  const safe = assertSafeTestDatabaseUrl(explicit);
  process.env.DATABASE_URL = safe;
  return {
    authorized: true,
    sanitized: parseSafeTestDatabaseUrlIdentity(safe).sanitized,
  };
}

/**
 * Fail closed for suites that mutate via Prisma.
 * Prefer this over reading process.env.DATABASE_URL directly.
 */
export function requireSafeTestDatabaseUrl(): string {
  const current =
    process.env.SA360_TEST_DATABASE_URL?.trim() || process.env.DATABASE_URL?.trim();
  return assertSafeTestDatabaseUrl(current);
}

export type ExplicitTestDatabaseTarget = {
  host: string;
  port: string;
  database: string;
};

/**
 * Fail closed before any write-capable integration test.
 * Requires SA360_TEST_DATABASE_URL. A general DATABASE_URL is not a substitute.
 * When both are set they must name the same local test database, host, and port.
 * The result has no user, password, or full URL.
 */
export function assertExplicitTestDatabaseTarget(env: {
  SA360_TEST_DATABASE_URL?: string | null;
  DATABASE_URL?: string | null;
} = process.env): ExplicitTestDatabaseTarget {
  const explicit = env.SA360_TEST_DATABASE_URL?.trim() ?? "";
  if (!explicit) {
    throw new Error(
      "SA360_TEST_DATABASE_URL is required before a write-capable integration test. " +
        "DATABASE_URL is not an acceptable substitute."
    );
  }
  const designated = parseSafeTestDatabaseUrlIdentity(explicit);
  const ambient = env.DATABASE_URL?.trim() ?? "";
  if (ambient) {
    let resolved: SafeTestDatabaseUrlIdentity;
    try {
      resolved = parseSafeTestDatabaseUrlIdentity(ambient);
    } catch {
      throw new Error(
        "Test database target is ambiguous: DATABASE_URL is set and is not the designated local test database."
      );
    }
    if (
      resolved.host !== designated.host ||
      resolved.port !== designated.port ||
      resolved.database !== designated.database
    ) {
      throw new Error(
        `Test database target is ambiguous: SA360_TEST_DATABASE_URL selects ${designated.host}:${designated.port}/${designated.database} ` +
          `and DATABASE_URL selects ${resolved.host}:${resolved.port}/${resolved.database}.`
      );
    }
  }
  return { host: designated.host, port: designated.port, database: designated.database };
}

/**
 * Node's test worker does not put `--test` on `process.argv`, and a shell that
 * already exported `NODE_ENV=development` keeps that value. `NODE_TEST_CONTEXT`
 * is the reliable signal in that worker.
 */
export function isNodeTestRuntime(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
  execArgv: readonly string[] = process.execArgv
): boolean {
  if (env.NODE_ENV === "test") return true;
  if (typeof env.NODE_TEST_CONTEXT === "string" && env.NODE_TEST_CONTEXT.length > 0) {
    return true;
  }
  return [...execArgv, ...argv].some(
    (arg) => arg === "--test" || arg.startsWith("--test")
  );
}

export type ExplicitTestDatabaseTarget = {
  host: string;
  port: string;
  database: string;
};

/**
 * Fail closed before any write-capable integration test.
 * Requires SA360_TEST_DATABASE_URL. A general DATABASE_URL is not a substitute.
 * When both are set they must name the same local test database, host, and port.
 * The result has no user, password, or full URL.
 *
 * Call this after `installTestDatabaseUrlLock`. The Cloud Agent `.env` intentionally
 * points `DATABASE_URL` at the local dev database and `SA360_TEST_DATABASE_URL` at
 * `sa360_test`; that split is rejected here until the lock retargets `DATABASE_URL`.
 */
export function assertExplicitTestDatabaseTarget(env: {
  SA360_TEST_DATABASE_URL?: string | null;
  DATABASE_URL?: string | null;
} = process.env): ExplicitTestDatabaseTarget {
  const explicit = env.SA360_TEST_DATABASE_URL?.trim() ?? "";
  if (!explicit) {
    throw new Error(
      "SA360_TEST_DATABASE_URL is required before a write-capable integration test. " +
        "DATABASE_URL is not an acceptable substitute."
    );
  }
  const designated = parseSafeTestDatabaseUrlIdentity(explicit);
  const ambient = env.DATABASE_URL?.trim() ?? "";
  if (ambient) {
    let resolved: SafeTestDatabaseUrlIdentity;
    try {
      resolved = parseSafeTestDatabaseUrlIdentity(ambient);
    } catch {
      throw new Error(
        "Test database target is ambiguous: DATABASE_URL is set and is not the designated local test database."
      );
    }
    if (
      resolved.host !== designated.host ||
      resolved.port !== designated.port ||
      resolved.database !== designated.database
    ) {
      throw new Error(
        `Test database target is ambiguous: SA360_TEST_DATABASE_URL selects ${designated.host}:${designated.port}/${designated.database} ` +
          `and DATABASE_URL selects ${resolved.host}:${resolved.port}/${resolved.database}.`
      );
    }
  }
  return { host: designated.host, port: designated.port, database: designated.database };
}

export type SprintTestDatabasePreflightStatus =
  | "aligned"
  | "explicit_only"
  | "expected_local_dev_split"
  | "missing_explicit"
  | "unsafe_explicit"
  | "remote_or_unsafe_database_url"
  | "ambiguous_test_targets";

export type SprintTestDatabasePreflight = {
  ok: boolean;
  status: SprintTestDatabasePreflightStatus;
  message: string;
  testTarget?: ExplicitTestDatabaseTarget;
  databaseUrlTarget?: ExplicitTestDatabaseTarget;
};

function parseLocalDatabaseIdentity(
  databaseUrl: string
): SafeTestDatabaseUrlIdentity | "remote_or_unsafe" {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    return "remote_or_unsafe";
  }
  const protocol = parsed.protocol.replace(/:$/, "").toLowerCase();
  if (protocol !== "postgres" && protocol !== "postgresql") return "remote_or_unsafe";
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!LOCAL_HOSTS.has(host)) return "remote_or_unsafe";
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, "").trim());
  if (!database) return "remote_or_unsafe";
  const port = parsed.port || "5432";
  const user = decodeURIComponent(parsed.username || "unknown");
  return {
    protocol,
    host,
    port,
    database,
    sanitized: `postgres://${user}@${host}:${port}/${database}`,
  };
}

/**
 * Agent preflight against the raw environment, including the documented local
 * dev/test split. This does not open a connection and does not return credentials.
 * `ok` means the explicit test URL is safe. It does not authorize writes through
 * `DATABASE_URL`.
 */
export function preflightSprintTestDatabase(
  env: {
    SA360_TEST_DATABASE_URL?: string | null;
    DATABASE_URL?: string | null;
  } = process.env
): SprintTestDatabasePreflight {
  const explicit = env.SA360_TEST_DATABASE_URL?.trim() ?? "";
  if (!explicit) {
    return {
      ok: false,
      status: "missing_explicit",
      message:
        "SA360_TEST_DATABASE_URL is required before Prisma-backed integration tests. DATABASE_URL is not a substitute.",
    };
  }
  let designated: SafeTestDatabaseUrlIdentity;
  try {
    designated = parseSafeTestDatabaseUrlIdentity(explicit);
  } catch (error) {
    return {
      ok: false,
      status: "unsafe_explicit",
      message: error instanceof Error ? error.message : "SA360_TEST_DATABASE_URL is unsafe",
    };
  }
  const testTarget = {
    host: designated.host,
    port: designated.port,
    database: designated.database,
  };
  const ambient = env.DATABASE_URL?.trim() ?? "";
  if (!ambient) {
    return {
      ok: true,
      status: "explicit_only",
      message: `SA360_TEST_DATABASE_URL selects ${testTarget.host}:${testTarget.port}/${testTarget.database}. DATABASE_URL is unset.`,
      testTarget,
    };
  }
  const resolved = parseLocalDatabaseIdentity(ambient);
  if (resolved === "remote_or_unsafe") {
    return {
      ok: false,
      status: "remote_or_unsafe_database_url",
      message:
        "DATABASE_URL is set and is not a localhost database. Do not run integration tests or migrations against it.",
      testTarget,
    };
  }
  const databaseUrlTarget = {
    host: resolved.host,
    port: resolved.port,
    database: resolved.database,
  };
  if (
    resolved.host === designated.host &&
    resolved.port === designated.port &&
    resolved.database === designated.database
  ) {
    return {
      ok: true,
      status: "aligned",
      message: `Test database target is ${testTarget.host}:${testTarget.port}/${testTarget.database}.`,
      testTarget,
      databaseUrlTarget,
    };
  }
  if (!/test/i.test(resolved.database)) {
    return {
      ok: true,
      status: "expected_local_dev_split",
      message:
        `SA360_TEST_DATABASE_URL selects ${testTarget.host}:${testTarget.port}/${testTarget.database}. ` +
        `DATABASE_URL selects local non-test database ${databaseUrlTarget.host}:${databaseUrlTarget.port}/${databaseUrlTarget.database}. ` +
        "The official API test command retargets DATABASE_URL before Prisma loads. " +
        "Import src/test/set-test-env.ts first, then call assertExplicitTestDatabaseTarget() before any write.",
      testTarget,
      databaseUrlTarget,
    };
  }
  return {
    ok: false,
    status: "ambiguous_test_targets",
    message:
      `Test database target is ambiguous: SA360_TEST_DATABASE_URL selects ${testTarget.host}:${testTarget.port}/${testTarget.database} ` +
      `and DATABASE_URL selects ${databaseUrlTarget.host}:${databaseUrlTarget.port}/${databaseUrlTarget.database}.`,
    testTarget,
    databaseUrlTarget,
  };
}

/**
 * Datasource URL for Prisma. Outside the test runtime this is `DATABASE_URL`.
 * Inside it, an explicit test URL is required to match `DATABASE_URL` and is the
 * URL Prisma actually uses.
 */
export function resolveLockedTestDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
  argv: readonly string[] = process.argv,
  execArgv: readonly string[] = process.execArgv
): string | undefined {
  const ambient = env.DATABASE_URL?.trim() ?? "";
  if (!isNodeTestRuntime(env, argv, execArgv)) {
    return ambient || undefined;
  }
  const explicit = env.SA360_TEST_DATABASE_URL?.trim() ?? "";
  if (explicit) {
    assertExplicitTestDatabaseTarget(env);
    return assertSafeTestDatabaseUrl(explicit);
  }
  return resolveTestPrismaDatabaseUrl(ambient);
}

/**
 * Validate a candidate DATABASE_URL for test Prisma clients.
 * Returns undefined when unset (non-DB unit tests may still import prisma).
 * Throws when set but unsafe — never silently accept production URLs.
 */
export function resolveTestPrismaDatabaseUrl(
  databaseUrl: string | undefined | null
): string | undefined {
  const trimmed = typeof databaseUrl === "string" ? databaseUrl.trim() : "";
  if (!trimmed) return undefined;
  return assertSafeTestDatabaseUrl(trimmed);
}
