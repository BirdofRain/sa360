import assert from "node:assert/strict";
import test from "node:test";

import nextConfig from "../../../next.config.ts";

async function funnelHeaders(nodeEnv: string): Promise<Record<string, string>> {
  const previous = process.env.NODE_ENV;
  (process.env as Record<string, string>).NODE_ENV = nodeEnv;
  try {
    const rules = await nextConfig.headers!();
    const rule = rules.find((entry) => entry.source === "/funnel/:path*");
    assert.ok(rule, "funnel header rule exists");
    return Object.fromEntries(rule.headers.map((header) => [header.key, header.value]));
  } finally {
    (process.env as Record<string, string>).NODE_ENV = previous ?? "test";
  }
}

test("funnel responses are never cached and never indexed", async () => {
  const headers = await funnelHeaders("production");
  assert.match(headers["Cache-Control"]!, /no-store/);
  assert.match(headers["Cache-Control"]!, /private/);
  assert.equal(headers["X-Robots-Tag"], "noindex, nofollow");
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.ok(headers["Referrer-Policy"]);
});

test("production CSP is same-origin only and forbids framing", async () => {
  const csp = (await funnelHeaders("production"))["Content-Security-Policy"]!;
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /connect-src 'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.match(csp, /form-action 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.equal(/https?:\/\//.test(csp), false, "no third-party origins");
});

test("development omits the CSP so the dev overlay keeps working", async () => {
  assert.equal((await funnelHeaders("development"))["Content-Security-Policy"], undefined);
});
