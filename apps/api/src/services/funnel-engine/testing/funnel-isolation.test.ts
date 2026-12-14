import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import net from "node:net";
import { dirname, join, relative, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { buildFunnelSubmissionPayload } from "../submission/build-funnel-lifecycle-payload.js";
import { MockFunnelSubmissionAdapter } from "../submission/mock-funnel-submission-adapter.js";
import { renderDisclosure } from "../engine/consent.js";
import { prepareSubmission } from "../engine/step-machine.js";
import { answerSequence, ctxAfterDwell, HAPPY_ANSWERS, startSession, syntheticFunnel } from "./funnel-test-harness.js";

const here = dirname(fileURLToPath(import.meta.url));
const engineRoot = resolve(here, "..");
const srcRoot = resolve(engineRoot, "../..");

const ALLOWED_PACKAGES = new Set(["zod", "@sa360/shared"]);
const FORBIDDEN_PATH_FRAGMENTS = [
  "prisma",
  "/db/",
  "redis",
  "bullmq",
  "queue",
  "ghl",
  "delivery",
  "source-intake",
  "lead-proof",
  "routing",
  "webhook",
  "meta",
  "zapier",
  "juiced",
  "outbox",
];

function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) listSources(full, out);
    else if (entry.endsWith(".ts") && !entry.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

function importsOf(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs: string[] = [];
  const pattern = /(?:import|export)\s[^;]*?from\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of text.matchAll(pattern)) specs.push(match[1] ?? match[2] ?? match[3] ?? "");
  return specs.filter(Boolean);
}

function closureOf(entries: string[]): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>();
  const packages = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop()!;
    if (files.has(file)) continue;
    files.add(file);
    for (const spec of importsOf(file)) {
      if (spec.startsWith(".")) {
        queue.push(resolve(dirname(file), spec.replace(/\.js$/, ".ts")));
      } else if (spec.startsWith("node:")) {
        packages.add(spec);
      } else {
        packages.add(spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]!);
      }
    }
  }
  return { files, packages };
}

describe("isolation: the proof of concept cannot reach persistence, queues, or delivery", () => {
  const entries = listSources(engineRoot);
  const { files, packages } = closureOf(entries);

  it("finds the engine sources", () => {
    assert.ok(entries.length > 15, `only ${entries.length} sources found`);
  });

  it("the import closure never touches database, Redis, queue, GHL, delivery, or intake modules", () => {
    for (const file of files) {
      const rel = `/${relative(srcRoot, file)}`.toLowerCase();
      for (const fragment of FORBIDDEN_PATH_FRAGMENTS) {
        assert.equal(rel.includes(fragment), false, `${rel} matches forbidden fragment "${fragment}"`);
      }
    }
  });

  it("the import closure uses only zod, @sa360/shared, and node builtins that cannot open sockets", () => {
    const allowedNode = new Set(["node:crypto"]);
    for (const pkg of packages) {
      if (pkg.startsWith("node:")) assert.ok(allowedNode.has(pkg), `unexpected builtin ${pkg}`);
      else assert.ok(ALLOWED_PACKAGES.has(pkg), `unexpected package ${pkg}`);
    }
  });

  it("only the pure lifecycle schema modules are imported from outside the engine", () => {
    const outside = [...files]
      .filter((file) => !file.startsWith(engineRoot))
      .map((file) => relative(srcRoot, file));
    assert.deepEqual(outside.sort(), ["schemas/lifecycle-event-names.ts", "schemas/lifecycle-event.schema.ts"]);
  });

  it("no engine source reads process.env except the dedicated flag module", () => {
    for (const file of entries) {
      if (file.endsWith("funnel-engine-env.ts")) continue;
      assert.equal(/process\.env/.test(readFileSync(file, "utf8")), false, `${relative(srcRoot, file)} reads process.env`);
    }
  });

  it("runtime: a full session and mock completion opens no sockets and makes no fetch calls", async () => {
    const connects: unknown[] = [];
    const fetches: unknown[] = [];
    const realConnect = net.Socket.prototype.connect;
    const realFetch = globalThis.fetch;
    net.Socket.prototype.connect = function patched(this: net.Socket, ...args: unknown[]) {
      connects.push(args[0]);
      throw new Error("network access attempted during funnel proof of concept");
    } as typeof net.Socket.prototype.connect;
    globalThis.fetch = (async (...args: unknown[]) => {
      fetches.push(args[0]);
      throw new Error("fetch attempted during funnel proof of concept");
    }) as typeof fetch;
    try {
      const started = startSession({ campaign_id: "syn_cmp_fex_burial_01" });
      const { version, brand } = syntheticFunnel();
      const session = (await answerSequence(started.ctx, started.session, HAPPY_ANSWERS)).session;
      const ctx = ctxAfterDwell(started.ctx, session);
      const disclosure = renderDisclosure(version.config, brand);
      const prepared = prepareSubmission(ctx, session, {
        stepKey: "consent",
        revision: session.revision,
        consent: { accepted: true, disclosureVersionKey: disclosure.versionKey, disclosureTextHash: disclosure.textHash },
      });
      assert.equal(prepared.kind, "ready");
      const payload = buildFunnelSubmissionPayload({
        session,
        version,
        brand,
        leadTypeKey: "final_expense_web_form",
        consent: {
          disclosureVersionKey: disclosure.versionKey,
          disclosureTextHash: disclosure.textHash,
          disclosureText: disclosure.text,
          sellerNames: [...version.config.consent.sellerNames],
          checkboxState: true,
          submitButtonLabel: disclosure.submitButtonLabel,
          consentedAt: ctx.now.toISOString(),
          ipTrust: "unverified",
          pageUrl: "https://fex-demo.localhost/funnel/fex-poc",
          privacyPolicyUrl: brand.privacyPolicyUrl,
          termsUrl: brand.termsUrl,
        },
        now: ctx.now,
      });
      const adapter = new MockFunnelSubmissionAdapter();
      const result = await adapter.submit({ payload, idempotencyKey: "isolation" });
      assert.equal(result.status, "accepted");
    } finally {
      net.Socket.prototype.connect = realConnect;
      globalThis.fetch = realFetch;
    }
    assert.deepEqual(connects, []);
    assert.deepEqual(fetches, []);
  });
});
