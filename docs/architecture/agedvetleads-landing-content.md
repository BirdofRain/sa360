# Aged Vet Leads landing content

Contract version: `landing_content_v1`  
Page key: `aged-vet-leads`  
Code: `packages/shared/src/landing-content.ts`

Matt edits copy in Admin C.O.C. at `/marketing/landing`. The public page stays on the built-in copy until an operator sets `SA360_LANDING_CONTENT_PUBLISHED_ENABLED=true` on the website process. This document is not the B01 funnel-settings or scheduling-URL contract. B03 can import `AgedVetLandingContent`, `AGED_VET_LANDING_EDITABLE_FIELDS`, and `validateAgedVetLandingContent` from `@sa360/shared`.

## What is still hardcoded

The React components own color, type, spacing, icons, and section layout. CTA destinations stay in code:

| Label | Destination |
| --- | --- |
| Get started / Create account | `/get-started/register` (preview query preserved) |
| Sign in | `/portal/login` |
| I have an invite | `/portal/invite` |
| Continue / submit request | `/portal/login?next=/portal/orders/new…` |

State lists, quantity presets, freshness options, and the request-ticket charge sentence stay in `lead-request-preview.ts`. There is no HTML or URL field.

## What is editable

Headlines, subheadings, body copy, CTA labels, proof points, aside stats, how-it-works steps, invite and account copy, footer lines, FAQ, and testimonials. FAQ and testimonials are in the contract and hidden by default, because the current page has neither section. Section visibility covers hero proof, the aside, the request preview, how it works, get started, FAQ, and testimonials. The hero itself cannot be removed.

`AGED_VET_LANDING_EDITABLE_FIELDS` is the field list. `AGED_VET_LANDING_DEFAULTS` is the copy rendered when no published override is applied. Validation collapses whitespace, rejects control characters, `<`, `>`, HTML entities, and `javascript:`, `data:`, and `vbscript:` URLs. Unknown keys are dropped.

## Draft, publish, rollback

Admin API, `x-sa360-admin-key` only. A portal key, portal assertion, or workspace key on the same request is `403`.

| Method | Path |
| --- | --- |
| GET | `/admin/v1/marketing/landing-pages/aged-vet-leads` |
| PUT | `/admin/v1/marketing/landing-pages/aged-vet-leads/draft` |
| POST | `/admin/v1/marketing/landing-pages/aged-vet-leads/publish` |
| POST | `/admin/v1/marketing/landing-pages/aged-vet-leads/rollback` |
| GET | `/admin/v1/marketing/landing-pages/aged-vet-leads/published` |

Writes send `expectedGeneration`. A stale generation is `409`. Publish copies the stored draft, not unsaved form state. Rollback copies an older revision into both the draft and a new published revision. History keeps 25 revisions and does not drop the revision just written. The actor stored on a revision is `admin-session`, not an email address.

The document is one JSON value on the existing `AdminRuntimeSetting` table. Key `marketing.landing_page.aged_vet_leads`. It is not in `RUNTIME_SETTING_KEYS` and does not change delivery, routing, or Meta mode. Locator sentinels `clientAccountId=landing-content` and `subaccountIdGhl=aged-vet-leads` keep the row out of client-scoped setting lookups. No Prisma migration.

The public page reads only `/published`, and only when `SA360_LANDING_CONTENT_PUBLISHED_ENABLED` is exactly `true`. Any other value, a failed read, or invalid JSON renders `AGED_VET_LANDING_DEFAULTS`.

## Staff access

`/marketing/landing` and `/marketing/landing-preview` use the Admin C.O.C. password gate. Observers are forbidden. Team-workspace and limited staff sessions are redirected. A portal session does not open the editor. The observer allowlist is unchanged.

## Held for B01

Do not add scheduling URLs, funnel ids, or shared funnel settings to this document. If a later change needs that shared model, wait for the B01 contract instead of writing a second settings store.
