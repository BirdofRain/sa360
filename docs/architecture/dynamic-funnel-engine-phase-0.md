# SA360 Dynamic Funnel Engine — Phase 0 architecture and integration contract

Status: **Proposed** (documentation only). No application code, migrations, deployments, live
lead submissions, or advertising changes are part of Phase 0.

Audience: engineers and agents implementing the first-party consumer funnel engine, plus the
reviewers who approve its schema, infrastructure, and compliance gates.

Interactive summary: [SA360 Dynamic Funnel Engine — Phase 0 canvas](https://cursor.com/canvas/store-714b553f-0feb-4061-b314-1175f948d409/5b410ca5-381c-4efd-ae3a-401864f1ba4a).
This file is the source of truth if the two differ.

## 1. Summary

SA360 is today a lead **intake, routing, inventory, and fulfillment** system. Every consumer
funnel that feeds it is hosted by someone else (LeadCapture.io, Meta Instant Forms, LeadConduit,
Zapier, Google Sheets). The only public web surface SA360 serves is the Aged Vet Leads **buyer**
shell at `/get-started`.

The dynamic funnel engine adds a first-party, multi-brand consumer funnel whose configuration,
branching, qualification, and availability logic stay on the API server. A thin Next.js renderer
shows one question at a time. On completion, the engine hands a lifecycle-shaped lead into the
existing `SourceLeadEvent` intake spine instead of creating a second lead store.

Recommendation: **GO for Phase 1**, a local, flag-gated proof of concept (one synthetic
final-expense funnel, synthetic campaign identifiers, in-memory sessions, synthetic availability,
mock submission adapter, no migrations). **NO-GO** for any production, persisted, or
live-delivery step until the gates in section 15 are cleared. Section 6.5 defines how landing
pages detect, retain, and use `fbclid`, `campaign_id`, `adset_id`, `ad_id`, and UTM parameters.

## 2. Non-negotiable boundaries

1. Attribution parameters (`fbclid`, `utm_*`, `campaign_id`, `adset_id`, `ad_id`, `placement`)
   are **untrusted marketing metadata**. They are never authentication, authorization, or a
   reason to change which questions a visitor must answer.
2. The engine **must not** vary content or flow on `fbclid` presence, IP address, user agent,
   referrer, or crawler identification. An ad reviewer, a crawler, and a consumer who all follow
   the same URL see the same funnel.
3. Every legitimate visitor can complete the advertised funnel **without** tracking parameters.
   A request with no parameters gets the funnel's default presentation and the same questions.
4. Campaign-specific presentation is limited to an allowlist of copy and imagery fields (section
   6.6). It exists to keep the landing page consistent with the advertised offer, not to hide one.
5. Proprietary logic (full step graph, branching rules, qualification, availability source,
   buyer and pricing intelligence) never leaves the API. The browser receives only the current
   step's rendered view model.
6. The engine is a **new source** into the existing intake pipeline, not a parallel lead system
   (root `AGENTS.md` rule 10).

## 3. Current architecture inventory

Maturity legend: **Ready** = production-used; **Partial** = exists but needs extension for this
use; **Missing** = nothing reusable exists.

### 3.1 Public landing pages and marketing site — Partial

| What | Where | Notes |
| --- | --- | --- |
| Aged Vet Leads buyer landing | `apps/admin-coc/src/app/get-started/page.tsx`, `src/components/public-site/**` | Server component wrapping a client landing. Brand copy is hardcoded. Buyer-facing, not consumer-facing. |
| Public registration | `src/app/get-started/register/page.tsx` → server action `src/app/actions/portal-register.ts` → `postPortalRegister` in `src/lib/client-portal-api/portal-register.ts` | Server action calls the API directly with a server-held key and forwards `x-forwarded-for`. **This is the pattern the funnel renderer should copy.** |
| Lead request handoff | `src/lib/public-site/lead-request-handoff.ts`, `lead-request-preview.ts` | Client-side `sessionStorage` preview; no API write. Not reusable for consumer funnels. |
| Docs | `docs/architecture/agedvetleads-public-mvp.md`, `agedvetleads-public-registration.md` | |

No step engine, no question renderer, no brand theming, and no consumer consent capture exist.

### 3.2 Next.js routing architecture — Ready (single brand)

- App Router, one app for Admin C.O.C., the customer portal, and the public buyer shell.
- `apps/admin-coc/src/middleware.ts` delegates to `resolveAdminCocRouteGate` in
  `src/lib/admin-coc-route-gate.ts`.
- Host isolation: `SA360_PUBLIC_MARKETING_HOSTS` (`src/lib/public-site/marketing-hosts.ts`)
  rewrites `/` to `/get-started` and returns 404 for every path not allowed by
  `isPublicHostnameAllowedPath` (`src/lib/public-site/marketing-paths.ts`).
- `next.config.ts` has no rewrites or headers; host behavior is middleware-only.
- Middleware cannot query Postgres, so host → brand resolution must happen in a server component
  or server action via the API, with an env allowlist as the outer gate.

### 3.3 Fastify public intake endpoints — Ready (server-to-server only)

| Route | File | Auth |
| --- | --- | --- |
| `POST /webhooks/ghl/lifecycle-event` | `apps/api/src/routes/webhook.ts` | `x-sa360-secret` |
| `POST /webhooks/leadcaptureio[/:routeKey]` | `apps/api/src/routes/webhook-leadcaptureio.ts` | `x-sa360-leadcapture-key` or Basic |
| `POST /sources/leadcapture/nextgen/lead-created` | `apps/api/src/routes/sources-leadcapture-nextgen.ts` | `x-sa360-leadcapture-nextgen-key` or Basic |
| `GET/POST /sources/facebook/lead-created`, `/webhooks/meta/leadgen` | `apps/api/src/routes/sources-facebook.ts` | Meta `X-Hub-Signature-256` (`apps/api/src/lib/meta-webhook.ts`) |
| `POST /sources/zapier/facebook-lead` | `apps/api/src/routes/sources-zapier-facebook.ts` | `x-sa360-zapier-facebook-key` |
| `POST /sources/leadconduit/facebook-lead` | `apps/api/src/routes/sources-leadconduit-facebook.ts` | `x-sa360-leadconduit-key` or Basic |
| `POST /sources/google-sheet/lead-created` | `apps/api/src/routes/sources-google-sheet.ts` | `x-sa360-secret` |

There is **no unauthenticated browser-facing lead endpoint**, and there should not be one. The
funnel API is called only by the Next.js server with a server-held key. CORS
(`@fastify/cors` in `apps/api/src/app.ts`) is optional and not needed for this design.

Gap: Fastify is not configured with `trustProxy`. `portalClientIpFromHeaders` in
`apps/api/src/services/portal-password-reset.service.ts` takes the first `x-forwarded-for` entry,
which a client can spoof unless the edge overwrites it. Consent IP evidence needs a defined
trusted-hop rule (section 9).

### 3.4 SourceLeadEvent and normalized lead persistence — Ready, with gaps

- `SourceLeadEvent` (`prisma/schema.prisma`) stores raw and normalized payloads, identity
  (`sourceProvider`, `sourceSystem`, `sourceLeadId`, `sourceLeadUid`), routing, duplicate risk,
  and delivery JSON. There is no separate `Lead` or `Consumer` table.
- Create and claim: `createSourceLeadEvent`, `claimSourceLeadEventByCanonicalIdentity`,
  `withCanonicalSourceLeadLock` in `apps/api/src/repositories/source-lead-event.repository.ts`.
- Normalized contract: `lifecycleEventSchema` in `apps/api/src/schemas/lifecycle-event.schema.ts`
  (strict). Requires `client_account_id`; offers `contact.zip`, `contact.state`,
  `attribution.*`, passthrough `routing`, and `lead_details.coverage_amount` plus
  `lead_details.niche` (string record).
- Shared post-normalize: `persistRoutingAndDuplicate` in
  `apps/api/src/services/source-intake/source-intake-routing-persist.ts` (routing dry run,
  duplicate risk, enrichment, proof). **It can schedule and then perform a GHL call after commit
  when a confirmed parent-URL association wins.** The proof of concept must not call it.
- Reference intake: `processLeadCaptureIoWebhookIntake` in
  `apps/api/src/services/source-intake/source-lead-intake.service.ts` (create event → normalize →
  validate → `persistRoutingAndDuplicate` → `trackCampaignInventorySafely`).
- Normalizer registry `SOURCE_LEAD_NORMALIZERS` in `source-lead-normalizer.registry.ts` lists
  only LeadCapture.io; Meta, LeadConduit, Zapier, Sheets, and NextGen each bypass it with their
  own `process*` service (duplication noted in 3.13).
- Enums `SourceLeadProvider` and `SourceLeadSystem` have **no first-party value**. Persisting a
  funnel lead requires a migration (section 10).
- Master client convention: LeadCapture uses `LEADCAPTURE_IO_MASTER_CLIENT_ACCOUNT_ID =
  "leadcapture_io"` (`source-intake.types.ts`) as `client_account_id` before routing resolves a
  buyer. A first-party funnel needs the same kind of house constant.

### 3.5 Attribution storage and Meta integration — Ready for Meta CAPI, Partial for funnels

- `LeadAttribution` stores `campaignId/Name`, `adsetId/Name`, `adId/Name`, `fbclid`, and
  `utmSource|Medium|Campaign|Content|Term`, keyed by `leadUid`. No `placement`, `pageId`, or
  `formId` columns.
- `lifecycleAttributionSchema` adds `fbc`, `fbp`, `meta_pixel_id`, `meta_dataset_id`. It is
  `.strict()`, so `placement` goes into `routing` (passthrough) rather than changing the contract.
- Meta Lead Ads intake: `meta-lead-graph.service.ts`, `meta-leadgen-fetch-queue.service.ts`,
  `meta-lead-capture.service.ts`, worker `apps/worker/src/processors/meta-leadgen-fetch.processor.ts`,
  runbooks `docs/runbooks/meta-lead-ads-*.md`.
- Meta CAPI: worker `processMetaDispatch` with `buildMetaPayload` in
  `apps/worker/src/services/meta-transform.service.ts` (hashes PII, derives `fbc` from `fbclid`),
  per-client config in `ClientConfig`, attempts in `MetaDispatchAttempt`. Enqueued only from the
  GHL lifecycle webhook today.
- No browser pixel integration anywhere.

### 3.6 ZIP, state, and geographic utilities — Partial

- `packages/shared/src/us-state.ts`: `CANONICAL_US_STATE_CODES` (50 + DC), `extractUsStateCode`,
  `extractUsZipCode`. Ready.
- Field aliases for ZIP synonyms: `apps/api/src/services/source-intake/source-field-alias.registry.ts`.
- Buyer-side state filters: `LeadOrder.statesJson`, `inventory-selection.service.ts`,
  `buyer-inventory-availability.service.ts` under `apps/api/src/services/ppl-fulfillment/`.
  These are order preferences, not licensing or consumer availability.
- **Missing:** ZIP → state lookup, ZIP validity, county/DMA, and any consumer-side availability or
  demand interface.

### 3.7 Compliance and consent evidence — Partial (good foundation)

- `LeadProof`: `consentText`, `consentVersion`, `consentCapturedAt`, `privacyPolicyVersion`,
  `termsVersion`, `submittedAt`, `ipAddress`, `userAgent`, `landingPageUrl`, `referrerUrl`,
  `formId/Name`, campaign fields, `proofStatus`, `proofMissingReasons`.
- `LeadProofArtifact`: provider enum (`leadcapture_io`, `leadconduit_facebook`, `meta_lead_ads`,
  `trustedform`, `manual`, `unknown`), types `CONSENT_CERTIFICATE`, `CRYPTOGRAPHIC_INTEGRITY`.
- `ConsentDisclosureVersion`: `versionKey`, `disclosureText`, `privacyPolicyUrl`, `termsUrl`,
  `effectiveFrom/To`, `active`, scoped by `sourcePlatform` + `formId`.
- Extraction: `extractLeadProofPacket` in `apps/api/src/services/lead-proof/lead-proof.service.ts`
  and `persistLeadProofFromPayload` in `lead-proof-ingest.service.ts` read loose keys such as
  `consent.consent_text`, `consent_version`, `landing_page_url`, `ip_address`, `user_agent`;
  `proof-artifact-extractor.service.ts` reads TrustedForm cert URLs.
- **Missing:** Jornaya/LeadiD provider value, seller-named consent, rendered-disclosure hash, and
  a first-party capture path. TCPA wording appears only in client SMS opt-in copy.

### 3.8 Redis and BullMQ — Ready

- Client: `apps/api/src/lib/redis.ts`. Fixed-window limiter: `consumeRedisRateLimit` in
  `apps/api/src/lib/redis-rate-limit.ts` (`sa360:rl:{bucket}`, hash PII first). Used for portal
  register and password reset.
- Sessions are **not** in Redis. Portal and staff sessions are signed HMAC cookies with a DB
  epoch (`apps/admin-coc/src/lib/client-portal/portal-session.ts`,
  `packages/shared/src/staff-google-session.ts`).
- Queues are named in `packages/shared/src/constants.ts` (`meta-dispatch`, `meta-leadgen-fetch`,
  `external-webhook-delivery`, and others), produced from `apps/api/src/services/*queue*` and
  consumed in `apps/worker/src/worker.ts` + `processors/`.

### 3.9 Brand, campaign, niche, and client-account models — Partial

- No `Brand`, `Domain`, or `Site` model. "Brand" today means hardcoded Aged Vet Leads copy, host
  allowlists, and the staff origin in `packages/shared/src/staff-sign-in-url.ts`.
- `ClientAccount` is the buyer/tenant (agent or agency). It is the wrong home for consumer
  brands.
- `ClientCampaign` is a request registry for buyer campaigns, not a consumer-facing campaign.
- `SourceFunnel` is a provider-generic **source identity** (`provider`, `providerFunnelId`,
  `parentUrlKey`, `nicheKey`, `leadTypeKey`, association and origin client). It is reusable as the
  identity row for each first-party funnel.
- Niches are string catalogs, not tables: `packages/shared/src/client-profile-catalog.ts`
  (`FEX`, `VET`, `MTG`, …), `packages/shared/src/campaign-lead-type.ts` (`final_expense_web_form`
  → inventory `final_expense`), `packages/shared/src/commerce-niches.ts`,
  `packages/shared/src/niche-display-name.ts`.

### 3.10 Public domain routing and DigitalOcean topology — Ready (documented, not in repo)

- `docs/deploy/digitalocean-app-platform.md`: three components (`sa360-api`, `sa360-worker`,
  `sa360-admin-coc`), managed Postgres and Redis/Valkey, a pre-deploy migrate job.
- No app spec, `.do/`, or Dockerfile in the repo; `infra/docker-compose.yml` is local Postgres and
  Redis only.
- New public hosts point at the existing admin-coc component after the env allowlist is set.

### 3.11 Feature flag patterns — Ready, inconsistent

- No central flag service. Small `*-env.ts` / `config.ts` helpers, default off.
- Two parsers coexist: exact `"true"` (e.g. `SA360_HISTORICAL_CAMPAIGN_CENSUS_ENABLED`,
  `SA360_CLIENT_CAMPAIGN_GHL_EXECUTION_ENABLED`) and a truthy set (`1|true|yes|on`, e.g.
  `NEXT_PUBLIC_SA360_SUPPORT_TICKETS_ENABLED`).
- Mode ceilings for delivery: `apps/api/src/lib/ghl-delivery-adapter-mode.ts`
  (`GHL_DELIVERY_ADAPTER_MAX_MODE`).
- Admin `/flags` page (`src/app/(dashboard)/flags/page.tsx`) is a static stub.

### 3.12 Existing marketing workspace and funnel functionality — Not reusable as an engine

- LeadCapture.io is an **external** funnel builder; SA360 ingests its leads and trust data
  (`docs/leadcapture/data-api-contract.md`, `docs/development/source-funnel-foundation.md`).
- Agent Workspace (`apps/admin-coc/src/app/agent-workspace/**`) serves agent guidance content in
  GHL. Not funnel configuration.
- `GuidanceResource` + `GuidanceResourceVersion` (mutable head, immutable numbered versions) is
  the right **pattern** for funnel versions.

### 3.13 Duplication found

| Duplication | Where | Impact on this work |
| --- | --- | --- |
| Three niche catalogs | `client-profile-catalog.ts`, `campaign-lead-type.ts`, `commerce-niches.ts` | Funnel config references `leadTypeKey` from `CAMPAIGN_LEAD_TYPE_KEYS` and derives niche from it; it adds no fourth list. |
| Two host parsers | `stripPort` in `marketing-hosts.ts` and `apps/api/src/lib/public-register-origin.ts` | Reuse `normalizeRequestHost` / `parsePublicMarketingHosts` in admin-coc rather than writing a third. |
| Normalizer registry bypassed | `SOURCE_LEAD_NORMALIZERS` vs per-source `process*` services | Register the funnel normalizer in the registry. |
| Two flag parsers | exact `"true"` vs truthy set | New flags use exact `"true"`. |
| `ClientConfig` vs `ClientAccount` Meta fields | `prisma/schema.prisma` | Out of scope; do not add a third Meta config home. |

## 4. Proposed implementation architecture

```
Browser (consumer)
   │ HTML forms (work without JavaScript), httpOnly session cookie
   ▼
admin-coc  /funnel/[funnelKey]   ← thin renderer, no funnel logic
   │ server component (GET current step) + server actions (answer/back/submit)
   │ x-sa360-funnel-key (server-only), x-forwarded-for, user-agent, host
   ▼
api  /internal/funnel/v1/*       ← private funnel engine, flag-gated (404 when off)
   ├─ config: FunnelVersion (Zod-validated, immutable, pinned per session)
   ├─ engine: step machine + branching evaluator (pure functions)
   ├─ attribution capture (first touch, allowlisted keys, sanitized)
   ├─ geo: GeoAvailabilityProvider (synthetic in PoC)
   ├─ sessions: FunnelSessionRepository (in-memory in PoC, Postgres later)
   ├─ events: FunnelEvent sink (in-memory/log in PoC, Postgres later)
   └─ submission: FunnelSubmissionAdapter
         ├─ mock (PoC; validates lifecycle payload, stores nothing durable)
         └─ source-intake (later; SourceLeadEvent + LeadProof + SourceFunnel)
                 └─ existing routing / inventory / delivery / future Juiced
```

Key decisions:

1. **Server-driven rendering.** Each request renders exactly one step from the API's view model.
   Answers post through Next.js server actions, then redirect (POST-redirect-GET), so the funnel
   works without client JavaScript and the step graph never ships to the browser.
2. **Browser never calls the API.** The Next.js server holds `SA360_FUNNEL_ENGINE_KEY` and calls
   the engine, as `postPortalRegister` does today. No CORS change; no new public API surface.
3. **Engine is pure where possible.** Branching, validation, and step transitions are pure
   functions over `(version config, session state, input)`. Persistence, geo, and submission sit
   behind interfaces so the PoC can run with in-memory and synthetic implementations.
4. **Version pinning.** A session pins the `FunnelVersion` it started on. Publishing a new version
   never changes an in-flight session.
5. **Host in admin-coc for the PoC.** It reuses the existing host-isolation middleware and needs no
   new DigitalOcean component. Before multi-brand production, re-decide whether consumer funnels
   move to a dedicated `apps/funnel-web` (smaller bundle, separate CSP, no admin code on consumer
   domains). Components written under `src/components/public-funnel/**` move without rework.

## 5. Ownership boundaries

| Area | Owner | Notes |
| --- | --- | --- |
| Engine core, config schema, branching, geo interface, submission adapters (`apps/api/src/services/funnel-engine/**`) | Ingestion lane | The engine is a new intake source. |
| Engine routes (`apps/api/src/routes/internal-funnel.ts`) | Ingestion lane | |
| Server-to-server key check (`apps/api/src/lib/funnel-engine-auth.ts`) | Auth/Account lane, or Ingestion with Auth review | `*-auth.ts` files sit in the Auth lane. |
| Public renderer (`apps/admin-coc/src/app/funnel/**`, `src/components/public-funnel/**`, `src/lib/public-funnel/**`) | Portal lane | Extends the public-site ownership. |
| Host gate changes (`admin-coc-route-gate.ts`, `public-site/marketing-*`) | Portal lane, reviewed by Auth/Account | Middleware touches portal session logic. |
| Prisma models, enum values, migrations | Auth/Account lane only, when authorized | See section 10. |
| Shared public view types and ZIP utility (`packages/shared/src/public-funnel-view.ts`, `us-zip.ts`) | Ingestion lane | Types only; no config or rules in `@sa360/shared`, because admin-coc transpiles it into browser bundles. |
| Consent text approval | Compliance/legal (human) | Engineering stores and versions it; it does not author it. |

Recommended follow-up: add a "Funnel" row to `docs/development/PARALLEL_AGENT_WORK.md` once the
owners agree. Phase 0 does not change the lane policy.

## 6. Data model and contracts

The PoC holds these as TypeScript types and a fixture file. Section 10 lists the tables a later,
authorized migration would add.

### 6.1 Brand configuration

```ts
type FunnelBrand = {
  brandKey: string;               // "demo-senior-benefits" (synthetic in PoC)
  displayName: string;
  legalEntityName: string;        // shown in consent and footer
  supportEmail?: string;
  supportPhone?: string;
  privacyPolicyUrl: string;
  termsUrl: string;
  theme: {                        // design tokens only; no raw CSS/HTML
    primaryColor: string;
    accentColor: string;
    logoUrl?: string;
    fontFamily?: "inter" | "system";
  };
  domains: Array<{ hostname: string; defaultFunnelKey: string; status: "active" | "disabled" }>;
};
```

The env allowlist `SA360_PUBLIC_FUNNEL_HOSTS` remains the outer gate even after brands move to the
database, matching `SA360_PUBLIC_MARKETING_HOSTS`.

### 6.2 Funnel definition and version

```ts
type FunnelDefinition = {
  funnelKey: string;                    // "fex-poc"
  brandKey: string;
  leadTypeKey: CampaignLeadTypeKey;     // "final_expense_web_form" (existing catalog)
  status: "draft" | "active" | "retired";
  publishedVersion: number | null;
};

type FunnelVersion = {
  funnelKey: string;
  version: number;                      // monotonic, immutable once published
  status: "draft" | "published" | "retired";
  configHash: string;                   // sha256 of canonical JSON
  publishedAt?: string;
  publishedBy?: string;
  config: FunnelConfig;
};

type FunnelConfig = {
  schemaVersion: 1;
  entryStepKey: string;
  steps: FunnelStep[];
  presentation: {
    default: PresentationCopy;
    variants: PresentationVariant[];    // section 6.6
  };
  consent: { disclosureVersionKey: string; submitButtonLabel: string };
  disqualifications: Record<string, { headline: string; body: string }>;
  sessionTtlHours: number;              // resume window, e.g. 72
};
```

`niche` is derived from `leadTypeKey` through `CAMPAIGN_LEAD_TYPE_*` in
`packages/shared/src/campaign-lead-type.ts`. The config does not carry its own niche list.

### 6.3 Question schema and supported types

```ts
type FunnelStep = {
  key: string;                          // stable answer key, e.g. "zip", "age_range"
  type: QuestionType;
  prompt: string;
  helpText?: string;
  required: boolean;
  options?: Array<{ value: string; label: string }>;   // choice types
  fields?: ContactField[];                              // contact type
  validation?: { pattern?: "zip5" | "email" | "us_phone"; minLength?: number; maxLength?: number };
  next: BranchRule[];                   // evaluated in order; first match wins
  defaultNext: StepTarget;              // required; guarantees a path forward
  leadMapping?: LeadFieldMapping;       // where the answer lands in the lifecycle payload
};
```

| Type | PoC | Purpose |
| --- | --- | --- |
| `zip` | Yes | 5-digit ZIP, resolved server-side to state; triggers availability check. |
| `single_choice` | Yes | Buttons (age range, objective, coverage amount). |
| `contact` | Yes | Grouped first name, last name, email, phone. |
| `consent` | Yes | Terminal review + disclosure + submit. Always last. |
| `multi_choice` | Later | Checkbox list. |
| `short_text` | Later | Free text with length limits. |
| `date_of_birth` | Later | Maps to `contact.date_of_birth` / `lead_details.date_of_birth`. |
| `interstitial` | Later | Non-input transition screen. |

### 6.4 Conditional branching model

```ts
type StepTarget =
  | { goto: string }                    // step key
  | { disqualify: string }              // key into config.disqualifications
  | { complete: true };                 // only from the consent step

type BranchRule = { when: Condition; then: StepTarget };

type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { answer: string; op: "eq" | "neq" | "in" | "not_in" | "exists"; value?: string | string[] }
  | { geo: "available" | "unavailable" }
  | { geoState: "in" | "not_in"; value: CanonicalUsStateCode[] };
```

Validation rules enforced when a version is loaded (PoC) or published (later):

- Conditions can reference **only** prior answers and the server's geo result. A rule that
  references attribution, IP, user agent, referrer, host, or time of day fails validation. This
  is how boundary 2 is enforced in code, not just policy.
- Every step is reachable from `entryStepKey`; every path reaches `consent` or a disqualification.
- `answer` conditions may reference only steps that are guaranteed to precede the current one.
- No cycles. "Back" is navigation history, not a graph edge.
- Disqualification pages state the real reason in plain language (for example, "not available in
  your area yet"). They are not decoys.

### 6.5 Campaign attribution model: detect, retain, use

This section defines how landing pages handle incoming URL parameters such as `fbclid`,
`campaign_id`, `adset_id`, and `ad_id`. The Phase 1 proof of concept uses **synthetic campaign
identifiers only** (section 6.5.5). It makes no Meta, Zapier, or advertising-configuration calls.

#### 6.5.1 Expected inbound URL shape

The future ad destination URL convention (documented here; no ad is changed in Phase 0 or 1):

```
https://<brand host>/?utm_source=facebook&utm_medium=paid_social&utm_campaign=<name>
  &campaign_id=<id>&adset_id=<id>&ad_id=<id>&placement=<placement>&site_source_name=<source>
```

Meta appends `fbclid` itself. In live ads the IDs would come from Meta URL macros
(`{{campaign.id}}`, `{{adset.id}}`, `{{ad.id}}`, `{{placement}}`, `{{site_source_name}}`); the
engine must tolerate a macro that was not substituted.

#### 6.5.2 Detect (server-side, once)

1. The admin-coc server component for `/funnel/[funnelKey]` (or `/` rewritten on a funnel host)
   receives `searchParams` and reads `_fbc` / `_fbp` first-party cookies if they exist. The PoC
   loads no pixel, so those cookies are normally absent.
2. The renderer **forwards** the raw query and those two cookies to `POST /sessions`. It does not
   parse, trust, or branch on them. Parsing lives in one place:
   `apps/api/src/services/funnel-engine/attribution/attribution-capture.ts`.
3. `captureFunnelAttribution(query, cookies, now)` applies these rules:

| Key | Accepted value | Notes |
| --- | --- | --- |
| `fbclid` | `[A-Za-z0-9._-]{1,512}` | Opaque click id. Never decoded or validated against Meta. |
| `campaign_id`, `adset_id`, `ad_id` | `[A-Za-z0-9._-]{1,128}` | Opaque tokens. `idFormat` records `numeric` (Meta-shaped) or `other` (for example `syn_…`). |
| `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term` | printable, ≤ 256 chars | Trimmed; control characters stripped. |
| `placement`, `site_source_name` | `[A-Za-z0-9._-]{1,64}` | |
| `_fbc`, `_fbp` cookies | `fb.<n>.<digits>.<token>`, ≤ 512 chars | Only if already present. |

- A value containing `{{` or `}}` is an unresolved macro: dropped, key name recorded in
  `droppedKeys` with reason `unresolved_macro`.
- A value that fails its pattern is dropped with reason `invalid_format`. Repeated keys keep the
  first value and record `duplicate_key`.
- Any key not in the allowlist is recorded by **name only** in `unrecognizedKeys`; its value is
  discarded. No PII-bearing parameter (for example a prefilled email) is ever retained.
- Detection never fails the request. Bad or missing parameters produce the default funnel.

```ts
type FunnelAttribution = {
  capturedAt: string;                   // server time at session start
  landingPath: string;                  // path only; the query is stored as parsed fields
  referrerHost?: string;                // host only; evidence, never branched on
  fbclid?: string;
  fbc?: string; fbp?: string;           // only when the cookies already existed
  utm_source?: string; utm_medium?: string; utm_campaign?: string;
  utm_content?: string; utm_term?: string;
  campaign_id?: string; adset_id?: string; ad_id?: string;
  idFormat?: { campaign_id?: "numeric" | "other"; adset_id?: "numeric" | "other"; ad_id?: "numeric" | "other" };
  placement?: string; site_source_name?: string;
  droppedKeys: Array<{ key: string; reason: "unresolved_macro" | "invalid_format" | "duplicate_key" }>;
  unrecognizedKeys: string[];
};
```

#### 6.5.3 Retain (session-scoped, server-side)

- `POST /sessions` stores the result as `session.attribution.firstTouch`. It is **immutable** for
  the life of the session and is what the lead carries.
- The parameters are **not** copied into cookies, `localStorage`, hidden form fields, or later
  URLs. The only cookie is the opaque `sa360_funnel_sid` token.
- The first answer posts through a server action and redirects to `/funnel/[funnelKey]` with no
  query string. From step 2 on, the parameters exist only in the server session, so they do not
  leak through later `Referer` headers or shared links.
- Refresh or return with a live session: the engine resumes that session. If the new query
  differs, it stores `session.attribution.lastObserved` and emits `attribution_observed`;
  `firstTouch` is unchanged.
- Expired session: a new session starts and captures the current query as its first touch.
- There is no cross-session or cross-device tracking. The PoC sets no identifying cookie beyond
  the session.
- Retention: PoC memory only. Later, `FunnelSession.attributionJson` follows the session
  retention window (section 9), and the submitted lead carries a copy in `SourceLeadEvent` and
  `LeadProof`. Funnel analytics keep only `campaign_id`, `adset_id`, `ad_id`, `utm_campaign`,
  and `placement`; `fbclid`, `fbc`, and `fbp` are purged with the session's contact data.

#### 6.5.4 Use (allowed and forbidden)

| Use | Allowed | How |
| --- | --- | --- |
| Presentation variant | Yes | Match precedence `ad_id` > `adset_id` > `campaign_id` > `utm_campaign`; no match → `default` (section 6.6). |
| Lead attribution | Yes | `firstTouch` → lifecycle `attribution` (`fbclid`, `fbc`, `fbp`, `utm_*`, `campaign_id`, `adset_id`, `ad_id`); `placement`, `site_source_name`, `funnel_key`, `funnel_version`, `brand_key`, `presentation_variant` → passthrough `routing`. No change to the strict attribution schema. |
| Proof record | Yes | `extractLeadProofPacket` already reads `attribution.campaign_id`, `adset_id`, `ad_id`, so `LeadProof.campaignId/adsetId/adId` fill without new code. Landing path goes in the raw payload root as `landing_page_url`. |
| Funnel analytics | Yes | `FunnelEvent.data` carries `campaign_id`, `adset_id`, `ad_id`, `presentation_variant` for step conversion by ad. |
| Meta CAPI (later) | Yes, later | Store `fbclid` + `capturedAt`; the existing `buildMetaPayload` derives `fbc`. The funnel does not derive it again or call Meta. |
| Media / geographic intelligence (later) | Yes, later | Join key `campaign_id` + `adset_id` + `ad_id` + resolved state. |
| Branching, question choice, disqualification, availability | **No** | Rejected by the config validator (section 6.4). |
| Consent text, seller list, legal links | **No** | Fixed per funnel version. |
| Authentication, rate-limit exemption, trust | **No** | Anyone can type these values; they prove nothing about the click source. |
| Hiding, swapping, or simplifying the funnel for reviewers or crawlers | **No** | Boundary 2; covered by the flow invariance test. |

`LeadAttribution` is currently written only by `upsertLeadAttribution` in
`apps/api/src/services/event-service.ts` (GHL lifecycle path). Whether the future source-intake
adapter also writes it is an open decision (section 14); the PoC writes nothing.

#### 6.5.5 Synthetic campaign identifiers for the proof of concept

All IDs use the `syn_` prefix so they can never be mistaken for real Meta IDs. They live in the
`fex-poc.v1.ts` fixture with the variants that reference them.

| Scenario | Query | Expected result |
| --- | --- | --- |
| A. No parameters | — | `default` copy; full flow; `firstTouch` empty except `capturedAt`, `landingPath` |
| B. Campaign match | `utm_source=facebook&utm_campaign=syn_fex_burial&campaign_id=syn_cmp_fex_burial_01&adset_id=syn_ads_fex_6079_01&ad_id=syn_ad_fex_burial_v1&placement=fb_feed&fbclid=syn_fbclid_0001` | Variant `burial-cost`; same steps as A; all values retained |
| C. Ad-level override | Same as B but `ad_id=syn_ad_fex_family_v2` | Variant `family-protection` (ad beats campaign); same steps |
| D. Unknown IDs | `campaign_id=syn_cmp_unknown_99` | `default`; ID retained for attribution |
| E. Unresolved macros | `campaign_id={{campaign.id}}&ad_id={{ad.id}}` | `default`; both keys in `droppedKeys` as `unresolved_macro` |
| F. `fbclid` only | `fbclid=syn_fbclid_0002` | `default`; `fbclid` retained |
| G. Hostile input | `ad_id=<script>`, 2,000-char `utm_term`, `email=a@b.test` | Values dropped (`invalid_format`); `email` recorded by name only |
| H. Crawler | Query B with a crawler user agent and a different IP | Identical to B |
| I. Resume with new query | B, then reload with C's query | Resumes; `firstTouch` = B, `lastObserved` = C, `attribution_observed` emitted |

Example mock-adapter payload fragment for scenario B (synthetic):

```json
{
  "client_account_id": "sa360_funnel",
  "attribution": {
    "source_platform": "facebook",
    "fbclid": "syn_fbclid_0001",
    "utm_source": "facebook",
    "utm_campaign": "syn_fex_burial",
    "campaign_id": "syn_cmp_fex_burial_01",
    "adset_id": "syn_ads_fex_6079_01",
    "ad_id": "syn_ad_fex_burial_v1"
  },
  "routing": {
    "niche_key": "final_expense",
    "placement": "fb_feed",
    "funnel_key": "fex-poc",
    "funnel_version": "1",
    "brand_key": "demo-senior-benefits",
    "presentation_variant": "burial-cost"
  }
}
```

`source_platform` is set to `facebook` only when `utm_source` or `fbclid` indicates it, and it
stays a label, not a trust claim.

### 6.6 Campaign-specific presentation

```ts
type PresentationCopy = {
  headline: string;
  subheadline?: string;
  heroImageUrl?: string;
  offerBullets?: string[];
};

type PresentationVariant = {
  variantKey: string;
  match: { utm_campaign?: string; campaign_id?: string; adset_id?: string; ad_id?: string };
  copy: Partial<PresentationCopy>;      // allowlisted fields only
};
```

A variant can change only the fields of `PresentationCopy`. It cannot add, remove, reorder, or
skip steps, change options, change consent, or change disqualification. With no parameters, or
with parameters that match no variant, the visitor sees `presentation.default` and the same flow.
Variant copy must be operator-reviewed text that matches the advertised offer. When several
variants match, the most specific wins: `ad_id`, then `adset_id`, then `campaign_id`, then
`utm_campaign`; ties go to the first variant in config order.

### 6.7 Funnel session model

```ts
type FunnelSession = {
  sessionId: string;                    // internal id
  tokenHash: string;                    // sha256 of the opaque cookie token; raw token never stored
  funnelKey: string;
  funnelVersion: number;                // pinned
  brandKey: string;
  host: string;
  status: "active" | "completed" | "disqualified" | "expired";
  currentStepKey: string;
  history: string[];                    // visited step keys, for back navigation
  answers: Record<string, string>;      // non-contact answers
  contact?: { firstName: string; lastName: string; email: string; phoneE164: string };
  geo?: { zip5: string; state: CanonicalUsStateCode; available: boolean; source: string };
  attribution: FunnelAttribution;
  presentationVariant: string;          // "default" or variantKey
  revision: number;                     // optimistic concurrency
  startedAt: string; lastActivityAt: string; expiresAt: string; completedAt?: string;
  submission?: { adapter: string; reference: string; submittedAt: string };
};
```

- Cookie: `sa360_funnel_sid`, httpOnly, `Secure`, `SameSite=Lax`, host-only, 128-bit random
  token. Expires with `sessionTtlHours`.
- Back navigation pops `history`, keeps later answers in memory so returning forward pre-fills,
  and re-evaluates branching on every forward step. If an earlier answer changes, answers for
  steps no longer on the path are discarded.
- Storage: in-memory map in the PoC. Postgres is the durable target (resume, evidence, audit);
  Redis is used only for rate limits and short locks, matching current conventions.

### 6.8 Geographic availability interface

```ts
interface GeoAvailabilityProvider {
  resolveZip(zip5: string): Promise<{ zip5: string; state: CanonicalUsStateCode; city?: string } | null>;
  checkAvailability(input: {
    leadTypeKey: CampaignLeadTypeKey;
    zip5: string;
    state: CanonicalUsStateCode;
  }): Promise<{ available: boolean; reasonKey?: string; source: string; evaluatedAt: string }>;
}
```

- PoC: `SyntheticGeoAvailabilityProvider` with a small fixture of ZIPs and an available-state
  list. It is clearly labeled synthetic and never presented as real coverage.
- Later: a real provider backed by buyer demand, licensing, or the future geographic demand and
  media intelligence work, behind the same interface.
- ZIP format and ZIP → state belong next to `us-state.ts` as `packages/shared/src/us-zip.ts`
  (format + prefix table only). The availability **result** stays server-side.

### 6.9 Consent evidence model

At the consent step the engine records:

| Field | Source |
| --- | --- |
| `disclosureVersionKey` | `config.consent.disclosureVersionKey` → `ConsentDisclosureVersion.versionKey` |
| `disclosureTextHash` | sha256 of the exact text rendered, with brand/seller names substituted |
| `sellerNames[]` | Named sellers/partners in the disclosure (supports one-seller-per-consent if counsel requires it) |
| `checkboxState` | Unchecked by default; must be checked by the consumer |
| `submitButtonLabel` | The label the consumer clicked |
| `consentedAt` | Server time |
| `ipAddress` | Trusted-hop client IP (section 9) |
| `userAgent` | Request header |
| `pageUrl` | Funnel URL without PII |
| `privacyPolicyUrl`, `termsUrl` | Brand config at that version |

On real submission these map into keys `extractLeadProofPacket` already reads
(`consent.consent_text`, `consent.consent_version`, `landing_page_url`, `ip_address`,
`user_agent`), so `LeadProof` fills without a new proof store. TrustedForm or Jornaya certificates
are a later step (`LeadProofArtifactProvider` already has `trustedform`; `jornaya` needs an enum
value).

Consent text is supplied and approved by compliance/legal. The PoC uses obviously synthetic text
marked "SYNTHETIC — NOT FOR PRODUCTION".

### 6.10 Submission adapter

```ts
interface FunnelSubmissionAdapter {
  readonly name: "mock" | "source_intake";
  submit(input: {
    session: FunnelSession;             // completed, consent recorded
    lifecyclePayload: LifecycleEventSchema;   // validated with lifecycleEventSchema
    consentEvidence: ConsentEvidence;
    idempotencyKey: string;             // funnel session id
  }): Promise<{ reference: string; status: "accepted" | "duplicate" | "rejected"; reason?: string }>;
}
```

- `buildFunnelLifecyclePayload` produces `client_account_id = "sa360_funnel"` (house constant,
  like `LEADCAPTURE_IO_MASTER_CLIENT_ACCOUNT_ID`), `event.event_name_internal = "lead_created"`,
  `contact.zip/state` from geo, `lead_details.coverage_amount`, and
  `lead_details.niche.{age_range, coverage_objective}`. It always validates against
  `lifecycleEventSchema`, including in mock mode.
- `MockFunnelSubmissionAdapter` (PoC): validates, logs a redacted summary, returns a synthetic
  reference. No database write, no queue, no network.
- `SourceIntakeFunnelSubmissionAdapter` (later, authorized): `createSourceLeadEvent` with the new
  provider/system values and `sourceLeadId = sessionId`, upsert/observe a `SourceFunnel` row
  (`provider = sa360_funnel`, `providerFunnelId = funnelKey`, `leadTypeKey`), persist `LeadProof`,
  then the existing routing/inventory path in a non-delivering mode until delivery is authorized.
- Juiced delivery is a downstream destination of the existing delivery engine (for example an
  `ExternalWebhookDestinationKind`), not a funnel-engine concern.
- `SA360_FUNNEL_SUBMISSION_MODE` accepts only `mock` until an explicit authorization adds
  `source_intake`.

### 6.11 Event and analytics model

```ts
type FunnelEvent = {
  eventId: string;
  sessionId: string;
  funnelKey: string; funnelVersion: number; brandKey: string;
  type:
    | "session_started" | "session_resumed" | "attribution_observed"
    | "step_viewed" | "answer_accepted" | "answer_rejected" | "step_back"
    | "geo_resolved" | "geo_unavailable" | "disqualified"
    | "consent_viewed" | "consent_accepted"
    | "submission_accepted" | "submission_failed" | "session_expired";
  stepKey?: string;
  presentationVariant: string;
  occurredAt: string;
  data?: Record<string, string | number | boolean>;   // no PII: no names, email, phone, IP
};
```

- Append-only. Contact values never appear in events; ZIP is reduced to state.
- Enough for step conversion, drop-off by step, variant comparison, and geo-unavailable rates.
- Future media intelligence and CAPI read from completed sessions and `SourceLeadEvent`; the
  funnel does not call Meta itself. Server-side `Lead` events would reuse `meta-dispatch` and
  `buildMetaPayload` once a brand-level pixel config exists.

## 7. API contract (Next.js server → private funnel engine)

All routes live under `/internal/funnel/v1`, return 404 unless `SA360_FUNNEL_ENGINE_ENABLED` is
exactly `"true"`, and require:

| Header | Meaning |
| --- | --- |
| `x-sa360-funnel-key` | Server-held shared secret (constant-time compare). Never `NEXT_PUBLIC_`. |
| `x-sa360-funnel-host` | Normalized request host (must be in the funnel host allowlist) |
| `x-sa360-funnel-session` | Opaque session token from the cookie (all routes except start) |
| `x-forwarded-for`, `user-agent` | Forwarded consumer values for rate limiting and consent evidence |

| Operation | Method and path | Request body | Response |
| --- | --- | --- | --- |
| Start session | `POST /sessions` | `{ funnelKey?, landingPath, query: Record<string,string>, cookies: { fbc?, fbp? }, referrer? }` | `201 { sessionToken, view }` |
| Retrieve current question / resume | `GET /sessions/current` | — | `200 { view }`; `410` if expired (renderer starts a new session) |
| Submit answer and advance | `POST /sessions/current/answers` | `{ stepKey, revision, value }` or `{ stepKey, revision, contact: {...} }` | `200 { view }`; `422 { view, errors }`; `409 { view }` on stale `stepKey`/`revision` |
| Navigate backward | `POST /sessions/current/back` | `{ stepKey, revision }` | `200 { view }` |
| Complete lead submission | `POST /sessions/current/submit` | `{ stepKey: "consent", revision, consent: { accepted: true, disclosureVersionKey, disclosureTextHash } , honeypot? }` | `200 { view }` with `status: "completed"`; idempotent per session |

Public view model (the only shape the browser ever sees):

```ts
type FunnelStepView = {
  status: "active" | "completed" | "disqualified";
  revision: number;
  brand: { displayName: string; legalEntityName: string; theme: FunnelBrand["theme"];
           privacyPolicyUrl: string; termsUrl: string };
  presentation: PresentationCopy;
  progress: { percent: number };        // coarse; does not reveal branch structure
  canGoBack: boolean;
  step?: {
    key: string;
    type: "zip" | "single_choice" | "contact" | "consent";
    prompt: string;
    helpText?: string;
    options?: Array<{ value: string; label: string }>;
    fields?: Array<{ name: string; label: string; inputMode: string; autocomplete: string; maxLength: number }>;
    prefill?: Record<string, string>;   // the visitor's own prior answer when navigating back
    consent?: { disclosureText: string; disclosureVersionKey: string; disclosureTextHash: string;
                submitButtonLabel: string };
  };
  errors?: Array<{ field: string; message: string }>;
  outcome?: { headline: string; body: string };   // completion or disqualification copy
};
```

Never in the view model: other steps, `next` rules, `defaultNext`, availability source or
coverage lists, raw attribution, scoring, buyer, price, or routing data.

Failure semantics: unknown funnel or host → `404` (renderer shows the brand's default funnel or a
plain not-found page, identically for every visitor); rate limited → `429`; engine disabled →
`404`.

## 8. Proposed file and module organization

```
apps/api/src/
  routes/internal-funnel.ts                       # routes + flag gate
  routes/internal-funnel.routes.test.ts
  lib/funnel-engine-auth.ts                       # x-sa360-funnel-key check (Auth lane review)
  services/funnel-engine/
    funnel-engine-env.ts                          # SA360_FUNNEL_ENGINE_ENABLED, SUBMISSION_MODE
    config/funnel-config.schema.ts                # Zod FunnelConfig
    config/funnel-config.validate.ts              # reachability, no attribution in conditions
    config/fixtures/fex-poc.v1.ts                 # synthetic final-expense funnel + brand
    engine/branching.ts                           # pure condition evaluator
    engine/step-machine.ts                        # start / answer / back / submit transitions
    engine/view-model.ts                          # FunnelStepView projection
    attribution/attribution-capture.ts
    geo/geo-availability.types.ts
    geo/synthetic-geo-availability.ts
    session/funnel-session.repository.ts          # interface
    session/in-memory-funnel-session.repository.ts
    events/funnel-event-sink.ts                   # interface + in-memory sink
    submission/funnel-submission-adapter.ts       # interface
    submission/mock-funnel-submission-adapter.ts
    submission/build-funnel-lifecycle-payload.ts  # validated by lifecycleEventSchema
    *.test.ts next to each module

packages/shared/src/
  public-funnel-view.ts                           # FunnelStepView types only
  us-zip.ts                                       # zip5 format + ZIP prefix → state

apps/admin-coc/src/
  app/funnel/[funnelKey]/page.tsx                 # server component; renders current step
  app/funnel/[funnelKey]/actions.ts               # server actions: answer / back / submit
  components/public-funnel/*.tsx                  # step renderers, brand shell, consent block
  lib/public-funnel/funnel-hosts.ts               # SA360_PUBLIC_FUNNEL_HOSTS (reuses marketing-hosts helpers)
  lib/public-funnel/funnel-engine-client.ts       # server-only fetch wrapper ("server-only" import)
```

New environment variables (all default off or empty):

| Variable | App | Semantics |
| --- | --- | --- |
| `SA360_FUNNEL_ENGINE_ENABLED` | api | Exact `"true"` enables routes; otherwise 404. |
| `SA360_FUNNEL_ENGINE_KEY` | api, admin-coc (server-only) | Shared secret. |
| `SA360_FUNNEL_SUBMISSION_MODE` | api | `mock` only, until authorized. Any other value fails startup. |
| `SA360_PUBLIC_FUNNEL_HOSTS` | admin-coc | Host allowlist for funnel hosts. Separate from `SA360_PUBLIC_MARKETING_HOSTS`. |

On a funnel host the allowed paths are `/` (rewritten to the host's default funnel),
`/funnel/**`, and the brand legal pages. Admin, portal, and buyer routes return 404 there.

## 9. Security, privacy, and compliance requirements

Anti-cloaking (must have automated tests):

- **Flow invariance test:** for every fixture funnel, the same answer sequence yields the same
  step sequence and the same outcome with no parameters, with `fbclid`, with every UTM key, with
  a crawler user agent, and with different IP and referrer values.
- **Default path test:** a request with no query parameters completes to the consent step.
- **Config validator test:** a branch condition that references attribution, IP, user agent,
  referrer, or host is rejected.
- **Variant scope test:** a variant that tries to set anything outside `PresentationCopy` fails
  schema validation.
- No `robots`/crawler-specific responses, no user-agent switches, no geo-IP gating in the funnel.

Proprietary logic:

- Config, rules, availability data, and future scoring live only in `apps/api`. Nothing in
  `packages/shared` beyond view types and ZIP format helpers.
- `funnel-engine-client.ts` imports `server-only`; the engine key never appears in a client bundle.
- View-model tests assert that no `next`, `defaultNext`, or non-current steps are present.

Input and abuse:

- Zod validation on every route; per-field length caps; enum-checked choice values.
- `consumeRedisRateLimit` buckets: session start per hashed IP, answers per session, submit per
  session and per hashed phone/email.
- Honeypot field and minimum time-to-submit; any CAPTCHA added later must gate submission the same
  way for every visitor and must not change funnel content.
- Optimistic concurrency (`revision`) and idempotent submit prevent double leads from double clicks.

Privacy:

- Contact PII is collected only at the contact step and stored only in the session (PoC: memory).
- No PII in URLs, events, logs, or analytics. `fbclid`, `fbc`, and `fbp` are treated as
  pseudonymous identifiers: kept in the session and the submitted lead only, purged with
  abandoned-session contact data. Use `packages/shared/src/webhook-payload-redact.ts`
  for any logged payload.
- Abandoned-session PII purge: define a retention window (proposal: purge contact fields 30 days
  after `expiresAt`) before persistent sessions ship.
- Cookies: session cookie only, httpOnly, `Secure`, `SameSite=Lax`. No third-party scripts in the
  PoC; CSP `default-src 'self'` on funnel routes.

Consent and evidence:

- Disclosure text is versioned in `ConsentDisclosureVersion` and approved by compliance before
  production; the engine records the exact rendered text hash.
- Checkbox unchecked by default; submit is disabled server-side unless `accepted: true` arrives
  with the matching `disclosureVersionKey` and `disclosureTextHash`.
- Seller naming is data-driven so a one-seller-per-consent policy is a config change.
- IP evidence: document and implement a trusted-hop rule (DigitalOcean edge, then Next.js, then
  API) before consent IPs are treated as evidence. Until then, mark IP as `unverified` in mock
  output.

Operational:

- Flags default off; no production env values are set in Phase 0 or the PoC.
- Mock adapter only; startup fails if submission mode is anything else.
- Synthetic brand names, domains (`*.localhost`), ZIPs, and disclosure text only.

## 10. Migration requirements

**Phase 0 and the local PoC need no migrations.** Later, an authorized Auth/Account-lane migration
would add (append-only, additive):

| Change | Why |
| --- | --- |
| `SourceLeadProvider.sa360_funnel`, `SourceLeadSystem.sa360_funnel_engine` | Persist first-party leads in `SourceLeadEvent` and `SourceFunnel`. |
| `FunnelBrand`, `FunnelBrandDomain` | Brand config and hostname → default funnel. |
| `FunnelDefinition`, `FunnelVersion` (`@@unique([definitionId, version])`, immutable published rows) | Versioned config, following `GuidanceResourceVersion`. |
| `FunnelSession` (`tokenHash` unique, pinned version, `sourceLeadEventId`) | Durable resume and evidence. |
| `FunnelEvent` (append-only, indexed by funnel/version/type/time) | Analytics. |
| `LeadProofArtifactProvider.jornaya` (optional) | If Jornaya LeadiD is adopted. |

No change is needed to `SourceFunnel.leadTypeKey`: `final_expense_web_form` already exists in
`CAMPAIGN_LEAD_TYPE_KEYS` and the check constraint.

## 11. Proof-of-concept scope and acceptance criteria

Synthetic final-expense funnel `fex-poc` v1 for synthetic brand "Demo Senior Benefits"
(`fex-demo.localhost`):

| # | Step | Type | Options / rule |
| --- | --- | --- | --- |
| 1 | `zip` | `zip` | 5 digits → synthetic state; unavailable → `disqualify: not_available` |
| 2 | `age_range` | `single_choice` | `50-59`, `60-69`, `70-79`, `80-85`, `under_50`, `over_85`; `under_50` / `over_85` → `disqualify: age_outside_program` |
| 3 | `coverage_objective` | `single_choice` | `burial_funeral`, `final_bills`, `leave_money`, `replace_existing` |
| 4 | `coverage_amount` | `single_choice` | `5k_10k`, `10k_15k`, `15k_25k`, `25k_plus`, `not_sure` |
| 5 | `contact` | `contact` | first name, last name, email, US phone |
| 6 | `consent` | `consent` | synthetic disclosure, unchecked checkbox, submit → mock adapter |

Acceptance criteria:

1. With `SA360_FUNNEL_ENGINE_ENABLED` unset, every `/internal/funnel/v1/*` route returns 404 and
   `/funnel/**` renders nothing new.
2. With the flag on locally, a visitor with **no** query parameters completes steps 1–6 and sees
   the completion page.
3. The same visitor with `fbclid`, all UTM keys, `campaign_id`, `adset_id`, `ad_id`, and
   `placement` sees the same steps; only allowlisted presentation copy may differ when a variant
   matches.
4. The flow invariance test (section 9) passes for IP, user-agent (including a crawler UA), and
   referrer variations.
5. Unavailable synthetic ZIP and out-of-range age reach truthful disqualification pages.
6. Back navigation returns to the previous step with the prior answer pre-filled; changing an
   earlier answer re-evaluates branching.
7. Resume: reloading or reopening within the TTL returns the current step; after expiry a new
   session starts.
8. Stale or double submissions return `409` or the same completed result; the mock adapter is
   called exactly once per session.
9. The mock adapter receives a payload that passes `lifecycleEventSchema` and contains the
   expected attribution, `routing` passthrough fields, and consent evidence keys that
   `extractLeadProofPacket` reads.
10. No database rows are written, no queue jobs are enqueued, and no outbound network calls are
    made (asserted in tests).
11. The browser receives only `FunnelStepView`; a test asserts the absence of rules and
    non-current steps.
12. The funnel works with JavaScript disabled.
13. Synthetic attribution scenarios A–I (section 6.5.5) each produce the stated variant,
    retained fields, and `droppedKeys` / `unrecognizedKeys`.
14. From step 2 onward no URL, cookie, hidden field, or client storage contains `fbclid`,
    `campaign_id`, `adset_id`, or `ad_id`; they exist only in the server session.
15. Scenario B's mock payload carries `firstTouch` values in `attribution` and `routing` exactly as
    the section 6.5.5 example shows, and `extractLeadProofPacket` on it yields the same
    `campaignId`, `adsetId`, `adId`.
16. Only `syn_`-prefixed campaign identifiers appear in fixtures and tests; no test or fixture
    calls Meta, Zapier, or any advertising API.
17. `pnpm --filter @sa360/api test`, `pnpm --filter @sa360/admin-coc test`,
    `pnpm --filter @sa360/admin-coc lint`, and `pnpm build` pass.

## 12. Incremental pull request plan

| PR | Scope | Lane | Gate |
| --- | --- | --- | --- |
| 0 | This document | — | Review |
| 1 | `packages/shared`: `public-funnel-view.ts`, `us-zip.ts` + tests | Ingestion | None |
| 2 | Engine core: config schema + validator, branching, step machine, view model, attribution capture, synthetic geo, fixture, lifecycle payload builder, mock adapter. Pure unit tests incl. anti-cloaking invariance. No routes. | Ingestion | None |
| 3 | `/internal/funnel/v1/*` routes behind flag, key check, in-memory sessions, rate limits, route tests | Ingestion (+ Auth review of key check) | None |
| 4 | admin-coc `/funnel/[funnelKey]`, server actions, components, funnel host allowlist, component tests, local demo recording | Portal (+ Auth review of gate) | None |
| — | **End of Phase 1 (local PoC).** GO/NO-GO review for persistence. | — | Product + engineering |
| 5 | Migration: enum values + funnel tables | Auth/Account | Explicit migration authorization |
| 6 | Prisma session/event repositories; `SourceIntakeFunnelSubmissionAdapter` in non-delivering mode; `SourceFunnel` registration | Ingestion | Authorization for `source_intake` mode |
| 7 | Brand/domain and version publishing in Admin C.O.C. | Quality or new Funnel owner | Product decision |
| 8 | Consent hardening: approved disclosure text, trusted-hop IP, TrustedForm/Jornaya | Ingestion + compliance | Legal approval |
| 9 | Real geo availability provider; media intelligence hooks | Ingestion | Data source decision |
| 10 | Juiced delivery destination via the existing delivery engine | Ingestion | Juiced contract + delivery authorization |
| 11 | Production hosts, DNS, CAPI | Ops | Explicit infrastructure authorization |

## 13. Existing services to reuse

| Need | Reuse | Do not |
| --- | --- | --- |
| Lead persistence | `SourceLeadEvent`, `createSourceLeadEvent`, `withCanonicalSourceLeadLock` | Create a `FunnelLead` table |
| Normalized shape | `lifecycleEventSchema`, `SOURCE_LEAD_NORMALIZERS` | Define a second lead schema |
| Source identity, lead type | `SourceFunnel`, `CAMPAIGN_LEAD_TYPE_KEYS` | Add a niche table or catalog |
| Consent and proof | `ConsentDisclosureVersion`, `LeadProof`, `LeadProofArtifact`, `extractLeadProofPacket` | Add a consent store |
| State codes | `CANONICAL_US_STATE_CODES`, `extractUsZipCode` | Copy state lists |
| Rate limiting | `consumeRedisRateLimit`, `hashRateLimitValue` | Build a new limiter |
| Redis / queues | `apps/api/src/lib/redis.ts`, queue names in `packages/shared/src/constants.ts` | New Redis clients |
| Host gating | `normalizeRequestHost`, `parsePublicMarketingHosts`, `resolveAdminCocRouteGate` | A third host parser |
| Server-to-API pattern | `postPortalRegister` (server action + server-held key + forwarded IP) | Browser → API calls |
| Versioning | `GuidanceResourceVersion` pattern | A new versioning style |
| Log redaction | `webhook-payload-redact.ts` | Ad-hoc redaction |
| Meta CAPI (later) | `meta-dispatch` queue, `buildMetaPayload` | Direct Graph calls from the funnel |

## 14. Risks and open decisions

1. **House client account.** `lifecycleEventSchema` requires `client_account_id`. Proposal:
   `"sa360_funnel"`, like `"leadcapture_io"`. Needs confirmation that routing and reports treat
   it as unassigned supply.
2. **Hosting.** admin-coc for the PoC; decide on `apps/funnel-web` before multi-brand production.
3. **Lane ownership.** The engine spans Ingestion, Portal, and Auth/Account; a named owner reduces
   coordination cost.
4. **`persistRoutingAndDuplicate` side effects.** It can trigger GHL after commit. The real adapter
   must run in a mode that cannot deliver until delivery is authorized.
5. **Consent IP trust.** First `x-forwarded-for` hop is spoofable without an edge rule.
6. **Consent policy.** Seller naming and disclosure wording are legal decisions; the model supports
   either answer.
7. **`LeadAttribution` writes.** It is written today only by `upsertLeadAttribution` on the GHL
   lifecycle path. Decide whether the future source-intake adapter also calls it, or whether
   `LeadProof` and `SourceLeadEvent` are enough for funnel leads.
8. **Session storage scale.** Postgres per-step writes are fine at expected volume; revisit if
   traffic grows by orders of magnitude.

## 15. GO / NO-GO for Phase 1

Phase 1 is the local proof of concept: PRs 1–4 in section 12.

**GO — Phase 1 implementation.** Why it is safe to start now:

- Every dependency it needs already exists: `lifecycleEventSchema`, `extractLeadProofPacket`,
  `CANONICAL_US_STATE_CODES`, `CAMPAIGN_LEAD_TYPE_KEYS` (`final_expense_web_form`),
  `consumeRedisRateLimit`, the admin-coc host-gating helpers, and the `postPortalRegister`
  server-to-API pattern.
- It needs no migration, no new infrastructure component, no credential, and no external service.
- Its riskiest path (`persistRoutingAndDuplicate` → GHL) is excluded by design and by test.
- The anti-cloaking and attribution rules can be enforced in code and tests, not just policy.

Phase 1 conditions:

1. Flags default off; no production environment values set.
2. Synthetic brand, `*.localhost` hosts, synthetic ZIPs, synthetic disclosure text, and
   `syn_`-prefixed campaign identifiers only.
3. Mock submission adapter only; startup fails on any other mode.
4. No Meta, Zapier, or advertising API calls; no ad configuration changes; no new credentials.
5. Flow invariance, view-model leak, and attribution scenario tests (acceptance criteria 3, 4,
   11, 13–16) pass before PR 2 and PR 4 merge.
6. Lane owners for engine (Ingestion) and renderer (Portal) acknowledged, with Auth/Account review
   of the key check and host gate.

**NO-GO — anything beyond Phase 1** until: migration authorization (PR 5), authorization for
`source_intake` submission mode, legal-approved consent text and a trusted-hop IP rule, a Juiced
contract, and explicit infrastructure authorization for public hosts.
