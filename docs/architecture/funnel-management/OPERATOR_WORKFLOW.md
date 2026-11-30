# Operator workflow

Admin C.O.C. → Admin Tools → Funnel management (`/marketing/funnels`).

The page is an admin session page. It is not on the observer allowlist and it is not served on the public marketing host. Manager and Operations Google sessions still land on Team Workspace or `/staff`, because the route gate only lets `admin_coc` into the dashboard.

## What Matt can do in this version

1. Read the capability table.
2. Click "Plan a sample duplicate".
3. Compare the desktop and mobile frames. Both show the same copied plain text. The frames are a draft preview, not a hosted page.
4. See that the sample route is `go.example.com/learn-copy`, public access is off, and the sample provider id is absent.

The sample does not read Postgres and does not call LeadCapture.

## What stays held

- Create or duplicate a real funnel
- Rename
- Save a unique live route
- Edit LeadCapture landing copy
- Publish or archive
- Turn on delivery or routing for a copy
- Run a provider A/B test

Scheduling changes, after B01 is approved and its flag is on, stay on the client LeadCapture source panel. Aged Vet copy, after B02 is approved, stays at `/marketing/landing`.

## Later, if a duplicate is approved

1. Operator chooses a source and types a new public route.
2. SA360 returns a plan. `executable` must stay false until provisioning exists.
3. For a LeadCapture source, a person provisions a new provider funnel and records the id SA360 is given. SA360 does not invent one.
4. The new row is a draft. It is not confirmed to a client, not bound to a routing rule, and not published.
5. Publish is a separate action with its own confirmation. Publishing a provider funnel is out of band until the live-on-create contradiction is resolved.

## Flags

Leave these unset:

- `SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED`
- `SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED`
- `SA360_LANDING_CONTENT_PUBLISHED_ENABLED`

Setting the catalog flag to exactly `true` enables `GET /admin/v1/funnel-management/catalog` and `POST /admin/v1/funnel-management/duplication-plan`. Both still refuse writes.
