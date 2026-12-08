#!/usr/bin/env node
/**
 * Renders a saved snapshot envelope (the JSON served by
 * GET /admin/v1/operational-health/snapshot) as the human-readable report.
 * Reads JSON on stdin or from a file path argument, writes the report to
 * stdout. Offline and read-only: no network, no credentials.
 *
 *   node scripts/render-ops-health-report.mjs envelope.json > report.md
 *
 * Requires `pnpm --filter @sa360/shared build` first.
 */
import { readFileSync } from "node:fs";

import { renderHealthReport } from "../packages/shared/dist/index.js";

const source = process.argv[2];
const raw = readFileSync(source ?? 0, "utf8");
let envelope;
try {
  envelope = JSON.parse(raw);
} catch {
  process.stderr.write("Input is not valid JSON.\n");
  process.exit(2);
}
if (envelope?.schema !== "sa360.ops.health-snapshot" || !envelope.freshness) {
  process.stderr.write("Input is not a sa360.ops.health-snapshot envelope.\n");
  process.exit(2);
}
process.stdout.write(renderHealthReport(envelope));
