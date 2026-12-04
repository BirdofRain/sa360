# Funnel management contract

`contractVersion`: `funnel_management_v1`
Code: `packages/shared/src/funnel-management.ts`

## Identity

| Field | Source of truth | Rule |
| --- | --- | --- |
| `sourceFunnelId` | `SourceFunnel.id` | Stable internal id. A duplicate does not reuse it. |
| `publicRoute` | `parentUrlKey` for LeadCapture, `/f/{slug}` for a future SA360 page | Unique per hosting kind. Query strings are not identity. |
| `providerFunnelId` | Provider UUID when the provider supplies one | Nullable. Never invented. Never copied onto a duplicate. |
| `provider` | `SourceLeadProvider` | `leadcapture_io` maps to `leadcapture_hosted`. No `sa360_hosted` enum value exists yet. |

`pageSlug` stays an operator convenience and is not a uniqueness key.

## Hosting

- `leadcapture_hosted`
- `sa360_hosted`
- `unmanaged_provider` (Facebook and anything else)

## State

Existing registry rows project as `lifecycle: unmanaged_observed` and `publiclyManagedBySa360: false`. A duplication plan is always `lifecycle: draft`, `publiclyAccessible: false`, `leadDeliveryActive: false`, `publishesAutomatically: false`, `executable: false`.

There is no publish, archive, or revision table in this version. A later write must send `expectedRevision` and return 409 on a stale revision, and must append an audit row. That persistence is not approved.

## What a duplicate may copy

- Template reference token
- Content reference token (not the B02 document body)
- Scheduling draft (`https` URL, optional CTA label) marked `appliedHere: false`. Persistence stays on `lal_funnel_operator_settings_v1`.
- Plain-text `headline`, `subheadline`, and `ctaLabel`

## What a duplicate must not copy

Prospects, analytics events, conversion counts, delivery receipts, routing associations, credentials, the provider funnel id, the original public route, and lead-delivery activation.

The plan's `forbidden` list is that set. `providerFunnelId` on the plan is always null.

## Content and scheduling ownership

| Concern | Owner | This contract |
| --- | --- | --- |
| Scheduling URL and CTA | B01 `lal_funnel_operator_settings_v1` | Reference only |
| Aged Vet Leads copy | B02 `landing_content_v1`, page key `aged-vet-leads` | Reference only. Do not write `AdminRuntimeSetting`. |
| Any other page body | Not stored | Held until a `SourceFunnel.id` revision table is approved |

Plain text rejects `<`, `>`, `&`, control characters, `javascript:`, `data:`, `vbscript:`, and `&#`. Rejection codes do not echo the rejected string.

## Public route

LeadCapture routes normalize to `hostname + pathname` from an `https` URL. `http`, userinfo, query, fragment, localhost, and a root path are rejected. The requested route must differ from the source route and from `existingPublicRoutes`.

SA360 routes must match `/f/{slug}` with a slug of 2–63 lowercase letters, digits, and hyphens. `/get-started` and other application paths are rejected.

## Attribution

The catalog returns `sourceFunnelId`, `parentUrlKey`, and `providerFunnelId`. `providerPixelId` is null because the registry does not store it. `countsAvailable` is false. Counts stay on source intake (`sourceCampaignId` is the provider id or the parent URL key) and on LeadCapture analytics.

## HTTP

Admin key required. A portal key, portal assertion, or workspace key on the same request is 403 before the admin key is accepted. Observers are not allowlisted.

| Method | Path | Flag |
| --- | --- | --- |
| GET | `/admin/v1/funnel-management/catalog` | `SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED=true` |
| POST | `/admin/v1/funnel-management/duplication-plan` | same |

Any other flag value is 404 and does not query. The plan endpoint does not write. Unknown JSON keys, including `credentials`, are 400.

## Access

Current gate: Admin C.O.C. admin session (`admin_coc` or the shared admin password). Team-workspace and limited staff sessions are redirected by the existing route gate.

Recommended later permission: `marketing_operator`, scoped to this catalog, the planner, B01 scheduling drafts, and B02 landing copy. Do not grant `admin_coc` to obtain that scope. This change does not add the enum value.
