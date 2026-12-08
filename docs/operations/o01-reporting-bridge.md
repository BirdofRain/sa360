# O01 reporting bridge (prepared, no publisher)

Status: stable JSON and a human-readable renderer exist. No Google Drive publisher is implemented.
It will not be implemented until scheduled ChatGPT access to the destination is proven.

## Machine format

The envelope served by `GET /admin/v1/operational-health/snapshot`
(`schema: sa360.ops.health-snapshot`, `schemaVersion: 1.0.0`). It is sanitized at build time and scanned
for contact data, credentials and connection strings before it is cached. Consumers must check
`schemaVersion` and treat a major bump as breaking. `freshness.servedAs` says whether the snapshot
is `current`, `historical_expired` or `none`. A consumer must never present a `historical_expired`
snapshot as current.

## Human format

`renderHealthReport(envelope)` in `@sa360/shared` (format version 1) is a pure function. Worst components
first, an explicit "What could not be verified" section, the counting rules, the coverage statements,
and a banner when the snapshot is historical. Every line comes from fields already in the sanitized JSON.

Offline use:

```
node scripts/render-ops-health-report.mjs envelope.json > report.md
```

The script needs `pnpm --filter @sa360/shared build` and makes no network call.

## What a future publisher must do

1. Fetch the envelope with the scoped diagnostics key (never the administrator key).
2. Refuse to publish when `freshness.servedAs` is not `current`, or publish the report with the
   historical banner intact.
3. Publish the JSON and the rendered report together, named by `snapshotId`.
4. Hold its own credential separately from SA360's, with write access to one destination only.
