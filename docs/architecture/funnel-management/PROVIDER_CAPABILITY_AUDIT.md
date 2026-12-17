# LeadCapture capability audit (B03)

Reviewed 30 November 2026 against the authenticated agency account `aaron@lifeagentlaunch.com` (Agency plan, 0 client workspaces) and against `origin/master` at `7d7dcc8e`. No funnel was created, cloned, edited, or published. No lead was submitted.

## What SA360 calls today

`apps/api/src/services/leadcapture-data-api/leadcapture-data-api.client.ts` issues only:

| Method | Path | Gate |
| --- | --- | --- |
| GET | `/v1/data/leads` | `SA360_LEADCAPTURE_TRUST_SYNC_ENABLED` plus token |
| GET | `/v1/data/leads/{id}` | same |

Inbound webhooks are `POST /webhooks/leadcaptureio` and `POST /sources/leadcapture/nextgen/lead-created`. Identity is `funnel_id` / `form_id` / `sa360_form_id` and normalized `parent_url`. `pixelId` is not part of that identity. `providerFunnelId` stays null when the webhook has a page URL and no UUID. Operator association creates a URL-only row and does not provision a page at LeadCapture.

`GET /api/public/funnels/{embedKey}` appears in a validation note. Application code does not call it.

## Agent tools that exist

These are LeadCapture agent tools on this connection, not SA360 HTTP clients. Schemas were read. The tools were not called, except read-only `whoami` and `list_funnels`.

| Need | Tool | What the tool description says | Safe for SA360 to automate now |
| --- | --- | --- | --- |
| Create | `create_funnel` | Draft, own URL and embed id, templates `blank`, `lead-magnet`, `quiz`, `webinar`, `waitlist`, `survey`. Requires `confirm: true`. | No. Help articles say a new funnel URL is live immediately. |
| Create from a description | `generate_funnel` | Builds a full funnel in one call. | No. Same publish contradiction, and it would create a live account funnel. |
| Duplicate | `clone_funnel` | Draft, new URL, new embed id. Leads and analytics are not copied. Integrations, credentials, and active state are copied. | No. Credential copy violates the duplication rules. |
| Publish / archive | `set_funnel_status` | `active`, `paused`, `draft`, `archived`. Visible to visitors immediately. Requires `confirm: true`. | No. |
| Landing content | `generate_landing_page`, `update_landing_element`, `update_landing_page_config`, `set_landing_items` | Edit the hosted landing page. | No. Not wired, and edits hit the provider account. |
| Templates | `create_funnel` template enum; help article "Using Templates to Get Started Fast" | Dashboard gallery plus six named agent templates. `list_skills` is a playbook list, not the gallery. | No list-gallery or assign-template HTTP call was found. |
| Custom domain / slug | Help articles "Setting Up Custom Domains" and "Publishing Your Funnel" | Account-level domain, unique path, set on the Publish tab. Default shape `app2.leadcapture.io/p/{path}`. | No tool parameter sets the domain or path. `update_funnel_settings` covers tracking and verification, not the URL. |
| Attribution id | `list_funnels` | Each row has its own `pixelId`. | Read-only observation. SA360 does not store `pixelId` on `SourceFunnel`. |
| UTM | `update_funnel_settings.utmAutoCapture` | Captures named URL parameters onto the lead. | Not an identity. Do not turn it on from SA360. |
| Experiments | `create_experiment`, `start_experiment`, `get_experiment_results` | Draft test clones the funnel, including integrations. Start sends traffic and publishes the variant. | No. |
| Analytics | `get_funnel_analytics`, `get_account_analytics` | Views, leads, conversion rate. | Read-only if a later approved adapter exists. Not called here. |

## Read-only account check

`list_funnels` (limit 50) returned 50 rows and `hasMore: true`. Statuses in that page were `draft` and `active`. Every row had a `pixelId`. Several `draft` rows still reported a non-zero lead count, so draft status is not proof that a funnel never captured leads, and changing status does not delete history (the status tool says leads and analytics are kept).

Funnel names and pixel ids are omitted from this note.

## Help-center contradiction

"Publishing Your Funnel (Hosted vs Embedded)" says the hosted URL is live when the funnel is created and that builder saves show up immediately. "Creating Your First Lead Funnel" says the same. `create_funnel` and `clone_funnel` say the result serves nobody until `set_funnel_status` publishes it.

Until someone verifies a brand-new funnel URL in a browser before and after `set_funnel_status`, SA360 must treat programmatic create as capable of serving traffic.

## Verdict

| Capability | Officially discoverable | Usable from SA360 in this sprint |
| --- | --- | --- |
| Programmatic create | Agent tool, contradicted by help docs | No |
| Duplication | Agent tool, copies credentials | No |
| Landing content updates | Agent tools and builder docs | No |
| Template management | Dashboard gallery; small create enum | No |
| Publication | Agent status tool and Publish tab | No |
| Custom domain or slug | Dashboard docs only | No |
| Independent attribution id | `pixelId` per funnel; SA360 uses `SourceFunnel` plus `parentUrlKey` / `providerFunnelId` | Identity already exists. No new provider id may be invented. |
