import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { BETTERSTACK_HEARTBEATS_FLAG } from "@sa360/shared";

import { createHeartbeatPublisher, type HeartbeatTransport } from "./better-stack-heartbeat.js";

const URL_OK = "https://uptime.betterstack.com/api/v1/heartbeat/synthetic-token-0001";
const ON = { [BETTERSTACK_HEARTBEATS_FLAG]: "true", BETTERSTACK_HEARTBEAT_URL_SHEETS_DRAIN: URL_OK } as NodeJS.ProcessEnv;
const healthy = { id: "sheets_drain", enabled: true, liveness: "healthy_idle" } as const;

function recorder(status = 200) {
  const calls: string[] = [];
  const transport: HeartbeatTransport = async (url) => {
    calls.push(url);
    return { status };
  };
  return { calls, transport };
}

test("with the flag off or not exactly true, nothing is sent", async () => {
  for (const flag of [undefined, "", "1", "TRUE", "false"]) {
    const { calls, transport } = recorder();
    const publisher = createHeartbeatPublisher({ transport, env: { ...ON, [BETTERSTACK_HEARTBEATS_FLAG]: flag as string } });
    assert.deepEqual(await publisher.publish(healthy), { outcome: "disabled" });
    assert.equal(calls.length, 0);
  }
});

test("a healthy drain sends exactly one GET to its own configured URL", async () => {
  const { calls, transport } = recorder();
  const publisher = createHeartbeatPublisher({ transport, env: ON });
  assert.deepEqual(await publisher.publish(healthy), { outcome: "sent" });
  assert.deepEqual(calls, [URL_OK]);
});

test("a stalled, failing, skipped or disabled drain is withheld and sends nothing", async () => {
  const { calls, transport } = recorder();
  const publisher = createHeartbeatPublisher({ transport, env: ON });
  for (const liveness of ["stalled", "failing", "skipped", "never_observed"]) {
    const result = await publisher.publish({ id: "sheets_drain", enabled: true, liveness });
    assert.equal(result.outcome, "withheld", liveness);
  }
  assert.equal((await publisher.publish({ id: "sheets_drain", enabled: false, liveness: "healthy_idle" })).outcome, "withheld");
  assert.equal(calls.length, 0);
});

test("a missing or non-Better-Stack URL is not sent", async () => {
  const { calls, transport } = recorder();
  assert.deepEqual(
    await createHeartbeatPublisher({ transport, env: { [BETTERSTACK_HEARTBEATS_FLAG]: "true" } as NodeJS.ProcessEnv }).publish(healthy),
    { outcome: "not_configured" }
  );
  assert.deepEqual(
    await createHeartbeatPublisher({
      transport,
      env: { [BETTERSTACK_HEARTBEATS_FLAG]: "true", BETTERSTACK_HEARTBEAT_URL_SHEETS_DRAIN: "https://evil.example/hook" } as NodeJS.ProcessEnv,
    }).publish(healthy),
    { outcome: "url_refused" }
  );
  assert.equal(calls.length, 0);
});

test("a failed send is reported without throwing and never exposes the URL", async () => {
  const failing = createHeartbeatPublisher({ transport: async () => ({ status: 500 }), env: ON });
  assert.deepEqual(await failing.publish(healthy), { outcome: "failed", code: "http_500" });
  const throwing = createHeartbeatPublisher({
    transport: async () => {
      throw new Error(`connect failed for ${URL_OK}`);
    },
    env: ON,
  });
  const result = await throwing.publish(healthy);
  assert.equal(result.outcome, "failed");
  assert.equal(JSON.stringify(result).includes("synthetic-token"), false);
});

test("the publisher is not wired into the worker and never touches the network in tests", () => {
  const worker = readFileSync(new URL("../worker.ts", import.meta.url), "utf8");
  assert.equal(worker.includes("better-stack-heartbeat"), false);
  const source = readFileSync(new URL("./better-stack-heartbeat.ts", import.meta.url), "utf8");
  for (const line of source.split("\n").filter((candidate) => candidate.includes("logger."))) {
    assert.equal(/[,{ ]url[,} ]/.test(line.replace(/"[^"]*"/g, "")), false, line);
  }
});
