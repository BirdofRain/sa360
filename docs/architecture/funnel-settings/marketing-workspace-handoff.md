# Marketing workspace handoff — funnel scheduling (B02 / B03)

## B02 — Website renderer

1. On each learn page load, resolve the page’s canonical `parentUrlKey` (hostname + pathname, no query).
2. `GET {SA360_API}/public/v1/funnel-operator-settings?parentUrlKey={encoded}`
3. If `settings.fallback === true`, render the **existing** hard-coded scheduling embed (no behavior change).
4. If `settings.fallback === false`, set the scheduling iframe/link `src` to `settings.schedulingUrl`.
5. When the template already includes a CTA block, honor `settings.ctaEnabled` and `settings.ctaLabel`.
6. Cache: respect `Cache-Control` on the API response (60s public).

Do **not** add admin credentials to the browser. Do **not** call admin routes from the marketing site.

## B03 — Attribution / tracking

- This settings contract does **not** modify LeadCapture embed ids, `sa360_*` payload fields, or UTM parameters.
- Continue to stamp source attribution from the existing page identity (`parentUrlKey` / funnel id).
- Conversion pixels should fire on the same DOM events as today; only the scheduling destination href may change when published.

## Operator walkthrough (staging)

1. Confirm `SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED=true` on **staging API only** (human approval).
2. Admin C.O.C. → client → LeadCapture sources → open **Scheduling** for the target source.
3. Paste the new **https** calendar link → **Save draft** (preview shows hostname).
4. **Publish** → verify public GET returns the new URL with `fallback: false`.
5. Load the live learn page with fallback still available until B02 ships the fetch; after B02, reload and click through scheduling.
6. To undo: **Rollback** restores the prior published URL from audit.

## Screenshots (capture after UI deploy)

- Draft saved with preview host
- Published state with revision/config version
- Public JSON response (redact if URL is sensitive)