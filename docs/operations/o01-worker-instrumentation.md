# O01 worker and drain instrumentation

Status: implemented, default off, not deployed.

## What it records

The worker writes sanitized evidence to Valkey. Nothing is written unless
`SA360_OPS_WORKER_INSTRUMENTATION_ENABLED` is exactly `true` on the worker component. With the flag
off no Valkey command is issued and the connection module is not loaded by the instrumentation.

| Signal | Key | Content |
| --- | --- | --- |
| Worker heartbeat | `sa360:ops:worker:heartbeat` (hash) | instance id, deployed commit (hex only), start time, last beat time, interval |
| Drain state | `sa360:ops:drain:<ghl_association\|company_sheets>:state` (hash) | last start, last completion, outcome enum, last success, duration, HTTP status, in-flight marker, consecutive failures, stalled job count, last aggregate counters |
| Hourly buckets | `sa360:ops:drain:<id>:hour:<YYYYMMDDHH>` (hash, 48h TTL) | attempts, ok, failed, skipped, summed aggregate counters, summed duration |

Heartbeat cadence is 30 seconds. A heartbeat older than three intervals is stale. State and
heartbeat keys expire after 7 days so a retired worker eventually reads as missing.

## What it never records

Lead data, contact identifiers, URLs, headers, credentials, response bodies, error text, or any
free-form string. Outcomes are an enumeration. Counters are non-negative integers read from the
drain response; unknown fields are dropped. The shared parsers drop any stored value that does not
match the contract, so a hostile or corrupted key reads as missing rather than as data.

## Semantics

- A completed drain means the drain request ran and the API answered. It is not customer delivery
  success. Records carry `semantics: "drain_execution_only"`.
- Idle healthy differs from stalled: a drain that ran recently with nothing to do is
  `healthy_idle`; a drain with no completion for three cadences is `stalled`; a drain in flight
  longer than the hang threshold is `stuck_in_flight`; failures are `failing`; skipped runs are
  `skipped` and never counted as success. See `classifyDrainLiveness` in `@sa360/shared`.
- A missing record is `never_observed`, never healthy and never zero.

## Behavior preserved

Scheduling, queue ownership, concurrency, attempts, retry behavior, request contents, and thrown
errors of both drain processors are unchanged. Instrumentation writes are fire-and-forget through
one ordered chain, are capped at 200 pending writes, and swallow their own failures (logged
sparsely). Drain code paths are not delayed by Valkey.

## Activation (requires separate approval)

1. Set `SA360_OPS_WORKER_INSTRUMENTATION_ENABLED=true` on the worker component only.
2. Deploy the worker. Confirm the heartbeat key appears and `lastBeatAt` advances every 30 seconds.

Rollback: unset the variable and redeploy. The keys expire on their own; nothing else changes.
