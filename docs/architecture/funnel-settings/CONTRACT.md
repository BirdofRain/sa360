# Funnel operator settings — contract (B01)

`contractVersion`: `lal_funnel_operator_settings_v1`

## Purpose

Authorized staff can change the **scheduling destination** (and optional thank-you CTA copy) for a hosted learn funnel **without** editing website source or triggering a frontend deploy. Published values are read by the public funnel renderer over HTTPS.

## Field ownership

| Field | Owner lane | Consumers |
| --- | --- | --- |
| `schedulingUrl` (draft + published) | **B01** persistence + admin API | **B02** website renderer, **B03** tracking shell (read-only) |
| `ctaEnabled`, `ctaLabel` | **B01** | **B02** when the page template already supports a post-submit CTA block |
| `SourceFunnel.id`, `parentUrlKey`, `providerFunnelId` | Ingestion / registry | All lanes (identity only) |
| UTM / attribution query params on the page URL | **B03** | Unchanged by this contract |

B01 does **not** own landing page layout, LeadCapture embed configuration, or funnel duplication.

## Persistence

Model: `SourceFunnelOperatorSettings` (1:1 with `SourceFunnel`).

- **Draft** columns are edited in Admin C.O.C.
- **Published** columns are exposed on the public read route.
- `revision` is optimistic concurrency for every write.
- `configVersion` increments on each successful publish.
- `SourceFunnelOperatorSettingsAudit` is append-only (`save_draft` | `publish` | `rollback`).

## Validation

- `schedulingUrl` must be absolute **https** (no `http`, no userinfo).
- Max length 2048.
- When `ctaEnabled` is true, `ctaLabel` is required (1–120 chars).

## Admin HTTP (`x-sa360-admin-key` + staff assertion on writes)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/admin/v1/source-funnels/:sourceFunnelId/operator-settings` | Always available with admin key |
| PUT | `/admin/v1/source-funnels/:sourceFunnelId/operator-settings` | Requires `SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED=true` |
| POST | `/admin/v1/source-funnels/:sourceFunnelId/operator-settings/publish` | Copies draft → published |
| POST | `/admin/v1/source-funnels/:sourceFunnelId/operator-settings/rollback` | Restores previous publish from audit |

Write body (PUT):

```json
{
  "expectedRevision": 2,
  "schedulingUrl": "https://api.leadconnectorhq.com/widget/booking/…",
  "ctaEnabled": true,
  "ctaLabel": "Schedule a call"
}
```

Admin response shape: `FunnelOperatorSettingsAdminDto` in `@sa360/shared`.

## Public HTTP (no auth)

`GET /public/v1/funnel-operator-settings?parentUrlKey=…` **or** `?sourceFunnelId=…`

Response:

```json
{
  "ok": true,
  "settings": {
    "contractVersion": "lal_funnel_operator_settings_v1",
    "sourceFunnelId": "…",
    "parentUrlKey": "go.lifeinsuranceforvets.com/learn-example",
    "providerFunnelId": "…",
    "configVersion": 1,
    "schedulingUrl": "https://…",
    "ctaEnabled": true,
    "ctaLabel": "Schedule a call",
    "fallback": false,
    "publishedAt": "2026-11-30T15:30:00.000Z"
  }
}
```

When no published URL exists, `schedulingUrl` is `null` and `fallback: true`. The website **must** keep its legacy embedded calendar link until operators publish a URL.

## Feature flag

- `SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED` — exact string `true` enables admin **writes** (save, publish, rollback). Default off in every environment until operations approves.

Public read is always available when a registry row exists.

## Migration / backfill

No automatic backfill from HTML or env. Operators publish per `SourceFunnel`. Optional manual map documented in the operator walkthrough — never commit live URLs in the repo.

## Rollback

`POST …/rollback` with current `expectedRevision` restores the **previous** published snapshot from audit history and aligns the draft to match.