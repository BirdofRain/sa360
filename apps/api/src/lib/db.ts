import { PrismaClient } from "@prisma/client";

import {
  isNodeTestRuntime,
  resolveLockedTestDatabaseUrl,
} from "./safe-test-database-url.js";

function prismaDatasourceUrl(): string | undefined {
  const safe = resolveLockedTestDatabaseUrl();
  if (!isNodeTestRuntime()) return safe;

  // Fail closed: test Prisma clients never accept an unsafe/general DATABASE_URL.
  if (!safe) return undefined;
  if (/connection_limit=/i.test(safe)) return safe;
  const sep = safe.includes("?") ? "&" : "?";
  // One slot per test worker — parallel test files each spawn a process; avoid exhausting Postgres.
  const limit = process.env.SA360_TEST_PRISMA_CONNECTION_LIMIT?.trim() || "1";
  return `${safe}${sep}connection_limit=${limit}&pool_timeout=20`;
}

const globalForPrisma = globalThis as unknown as { __sa360Prisma?: PrismaClient };

function createPrismaClient(): PrismaClient {
  const url = prismaDatasourceUrl();
  return new PrismaClient(
    url
      ? {
          datasources: { db: { url } },
        }
      : undefined
  );
}

export const prisma = globalForPrisma.__sa360Prisma ?? createPrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__sa360Prisma = prisma;
}

if (isNodeTestRuntime()) {
  process.once("beforeExit", () => {
    void prisma.$disconnect();
  });
}
