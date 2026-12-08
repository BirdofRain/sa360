# O01 Better Stack heartbeats (prepared, not activated)

Status: contracts and a default-off publisher exist. No Better Stack account change, no heartbeat URL,
no request and no paging has been configured or sent. The publisher is not wired into the worker.

## Principles

- A heartbeat means the named function is working, not that a process is running. A stalled, failing,
  skipped or unobserved drain never pings, so Better Stack alerts on the missing ping.
- A feature that is intentionally off pauses its monitor. It does not ping and does not alert.
- Heartbeat URLs are secrets. They are read from the environment at send time, never logged, never
  stored in a snapshot, and refused unless they are `https` on a Better Stack host.
- The publisher takes an injected transport. Tests and CI never send a request.

## Contracts (`HEARTBEAT_CONTRACTS` in `@sa360/shared`)

| Heartbeat | Secret variable | Sender | Period | Grace | Ping only when |
| --- | --- | --- | --- | --- | --- |
| Worker process | `BETTERSTACK_HEARTBEAT_URL_WORKER` | worker | 60 s | 180 s | The worker's instrumentation heartbeat was written within three 30 s intervals |
| GHL association drain | `BETTERSTACK_HEARTBEAT_URL_GHL_DRAIN` | worker | 60 s | 300 s | Last drain completed with liveness `healthy_active` or `healthy_idle` |
| Company Sheets drain | `BETTERSTACK_HEARTBEAT_URL_SHEETS_DRAIN` | worker | 60 s | 300 s | Same |
| Health snapshot generation | `BETTERSTACK_HEARTBEAT_URL_SNAPSHOT` | api | 300 s | 900 s | A collection finished with outcome `success` and a non-partial snapshot |

Master switch: `SA360_BETTERSTACK_HEARTBEATS_ENABLED`, exactly `true`. Default off.

## 14-day baseline plan (no paging, no thresholds)

1. Create the four heartbeat monitors in Better Stack with paging disabled and no escalation policy.
2. Deploy PR1 to PR3 with every flag off, then enable worker instrumentation and snapshot collection
   (see `o01-production-readiness.md`). Do not enable heartbeats yet.
3. Wire the publisher (a small follow-up PR, reviewed separately) and enable it with the monitors in
   record-only mode.
4. For 14 days record: missed-ping count per monitor, longest gap, ping-to-ping jitter, snapshot
   `unverifiedCount` over time, drain `healthy_idle` versus `healthy_active` mix, and intake volume
   per hour by source.
5. Day 14: review the record, set per-monitor grace from observed jitter, set intake expectations per
   source from the observed hourly distribution, and only then propose paging. Paging activation is a
   separate approval.

## Better Stack admin setup requirements (Sam)

- A Better Stack team and an on-call or notification policy to attach later (leave unattached now).
- Four heartbeat monitors with the periods and grace values above, paging off.
- The four heartbeat URLs stored as DigitalOcean App Platform `SECRET` variables on the named
  component (worker for three, API for the snapshot heartbeat). No value goes in the repository.
- Confirmation of which Better Stack hostname the URLs use; the publisher accepts
  `uptime.betterstack.com` and `betteruptime.com`.
