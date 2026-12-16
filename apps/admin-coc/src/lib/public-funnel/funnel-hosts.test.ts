import assert from "node:assert/strict";
import test from "node:test";

import {
  DEFAULT_FUNNEL_SEGMENT,
  FUNNEL_ENGINE_ENABLED_ENV,
  isFunnelEngineEnabled,
  isFunnelPath,
  isPublicFunnelHost,
  PUBLIC_FUNNEL_HOSTS_ENV,
  resolvePublicFunnelGate,
} from "./funnel-hosts.ts";

const HOSTS = "fex-demo.localhost, other-demo.localhost:3100";

test("env names are documented and nothing is enabled by default", () => {
  assert.equal(PUBLIC_FUNNEL_HOSTS_ENV, "SA360_PUBLIC_FUNNEL_HOSTS");
  assert.equal(FUNNEL_ENGINE_ENABLED_ENV, "SA360_FUNNEL_ENGINE_ENABLED");
  assert.equal(isFunnelEngineEnabled({}), false);
  assert.equal(isPublicFunnelHost("fex-demo.localhost", undefined), false);
  assert.equal(isPublicFunnelHost("localhost", ""), false);
});

test("the engine flag is enabled only by the exact string true", () => {
  for (const value of ["", "1", "TRUE", "True", "yes", " true", "true "]) {
    assert.equal(isFunnelEngineEnabled({ SA360_FUNNEL_ENGINE_ENABLED: value }), false, JSON.stringify(value));
  }
  assert.equal(isFunnelEngineEnabled({ SA360_FUNNEL_ENGINE_ENABLED: "true" }), true);
});

test("funnel hosts are parsed with ports stripped and matched exactly", () => {
  assert.equal(isPublicFunnelHost("fex-demo.localhost", HOSTS), true);
  assert.equal(isPublicFunnelHost("other-demo.localhost", HOSTS), true);
  assert.equal(isPublicFunnelHost("evil-fex-demo.localhost", HOSTS), false);
  assert.equal(isPublicFunnelHost("fex-demo.localhost.evil.example", HOSTS), false);
  assert.equal(isPublicFunnelHost(null, HOSTS), false);
});

test("funnel paths are /funnel and /funnel/**, not look-alikes", () => {
  assert.equal(isFunnelPath("/funnel"), true);
  assert.equal(isFunnelPath("/funnel/fex-poc"), true);
  assert.equal(isFunnelPath("/funnelx"), false);
  assert.equal(isFunnelPath("/portal/funnel"), false);
});

test("not a funnel concern: returns null so existing gates run unchanged", () => {
  for (const pathname of ["/", "/portal", "/login", "/get-started", "/api/health", "/action-center"]) {
    assert.equal(
      resolvePublicFunnelGate({ pathname, host: "admin.example", hostsEnvRaw: HOSTS, engineEnabled: true }),
      null,
      pathname
    );
    assert.equal(resolvePublicFunnelGate({ pathname, host: "fex-demo.localhost" }), null, `${pathname} with nothing configured`);
  }
});

test("engine flag off: funnel paths and funnel hosts return 404 and nothing new renders", () => {
  for (const [pathname, host] of [
    ["/funnel/fex-poc", "fex-demo.localhost"],
    ["/funnel/fex-poc", "admin.example"],
    ["/", "fex-demo.localhost"],
    ["/portal", "fex-demo.localhost"],
  ] as const) {
    assert.deepEqual(
      resolvePublicFunnelGate({ pathname, host, hostsEnvRaw: HOSTS, engineEnabled: false }),
      { kind: "not-found" },
      `${host}${pathname}`
    );
  }
});

test("funnel path on a non-funnel host is a 404 even when the engine is enabled", () => {
  assert.deepEqual(
    resolvePublicFunnelGate({ pathname: "/funnel/fex-poc", host: "admin.example", hostsEnvRaw: HOSTS, engineEnabled: true }),
    { kind: "not-found" }
  );
  assert.deepEqual(
    resolvePublicFunnelGate({ pathname: "/funnel/fex-poc", host: "admin.example", hostsEnvRaw: "", engineEnabled: true }),
    { kind: "not-found" }
  );
});

test("funnel host: root rewrites to the host default, /funnel/** is allowed, everything else is 404", () => {
  const input = { host: "fex-demo.localhost", hostsEnvRaw: HOSTS, engineEnabled: true };
  assert.deepEqual(resolvePublicFunnelGate({ ...input, pathname: "/" }), {
    kind: "rewrite",
    pathname: `/funnel/${DEFAULT_FUNNEL_SEGMENT}`,
  });
  for (const pathname of ["/funnel/fex-poc", "/funnel/fex-poc/start", "/funnel/fex-poc/answer", "/funnel/fex-poc/legal/privacy"]) {
    assert.deepEqual(resolvePublicFunnelGate({ ...input, pathname }), { kind: "allow", funnelHost: true }, pathname);
  }
  for (const pathname of [
    "/portal",
    "/login",
    "/get-started",
    "/api/client-portal/me",
    "/admin",
    "/action-center",
    "/staff",
    "/dev",
    "/health",
    "/integrations/oauth/callback",
  ]) {
    assert.deepEqual(resolvePublicFunnelGate({ ...input, pathname }), { kind: "not-found" }, pathname);
  }
});

test("funnel host: traversal, encoding, and double-slash paths never reach another surface", () => {
  const input = { host: "fex-demo.localhost", hostsEnvRaw: HOSTS, engineEnabled: true };
  for (const pathname of ["/funnel/../portal", "/funnel//x", "/funnel/%2e%2e/portal", "/funnel/x/", "/funnel\\x"]) {
    assert.deepEqual(resolvePublicFunnelGate({ ...input, pathname }), { kind: "not-found" }, pathname);
  }
});

test("forwarded host wins over the host header, like the marketing gate", () => {
  assert.deepEqual(
    resolvePublicFunnelGate({
      pathname: "/portal",
      forwardedHost: "fex-demo.localhost",
      host: "internal.example",
      hostsEnvRaw: HOSTS,
      engineEnabled: true,
    }),
    { kind: "not-found" }
  );
});
