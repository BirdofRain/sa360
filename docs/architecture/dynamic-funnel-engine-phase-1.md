# SA360 Dynamic Funnel Engine — Phase 1 implementation record

Status: **Phase 1 implementation complete, awaiting review** (local, flag-gated proof of concept; nothing merged or deployed). Source of truth for behavior is
[`dynamic-funnel-engine-phase-0.md`](./dynamic-funnel-engine-phase-0.md) (architecture PR #412).
This file records only what Phase 1 decided, deviated on, deferred, and verified. If the two
differ on contract behavior, Phase 0 wins unless a deviation is listed in section 4.

Authorization: **GO** for Phase 1 (Phase 0 PRs 1 to 4). Everything after that (persistence,
migrations, distribution, deployment, real delivery) remains **NO-GO**.

Accountable technical owner: **Sam Hebda**. Workstream and agent ownership:
`docs/development/PARALLEL_AGENT_WORK.md`.

## 1. Step 0 readiness (verified 2026-12-14)

| Check | Result |
| --- | --- |
| PR #412 head | `63e61b7b5a6e452e7bd4405a2514ce23b0940c92` on `cursor/dynamic-funnel-engine-phase-0-4c8f` |
| PR #412 state | Open, `MERGEABLE`, merge state `CLEAN`, base `master` |
| PR #412 CI | `pnpm build:api` SUCCESS, `pnpm build:admin-coc` SUCCESS (the only two checks) |
| Conflicts with `master` | None. `master` is `6777f834`; #412 adds one docs file only |
| Contract | 1,031 lines, 17 acceptance criteria (section 11), 9 attribution scenarios A to I (6.5.5) |
| Unresolved CI failures | None |

### Implementation base and stacked dependency

PR #412 is **unmerged**. Phase 1 therefore stacks on its branch so the contract is in the tree
the reviewers see:

```
master
  └─ PR #412  cursor/dynamic-funnel-engine-phase-0-4c8f        (docs only, unmerged)
       └─ PR 1  cursor/dfe-p1-shared-view-zip-06f5             base = PR #412 branch
            └─ PR 2  cursor/dfe-p2-engine-core-06f5            base = PR 1 branch
                 └─ PR 3  cursor/dfe-p3-internal-routes-06f5   base = PR 2 branch
                      └─ PR 4  cursor/dfe-p4-public-funnel-06f5  base = PR 3 branch
```

Merge order is strictly bottom up. Nothing is merged without explicit authorization. After PR #412
merges, retarget PR 1 to `master`; after each parent merges, retarget the next PR the same way.
None of the Phase 1 code depends on the Phase 0 document at build time, so the stack is a review
dependency, not a code dependency.

### Parallel-agent conflict inspection

Open PRs were checked for the files Phase 1 touches. Phase 1 owns only new paths, plus these
shared files edited minimally:

| Shared file | Phase 1 edit | Other open PRs touching it |
| --- | --- | --- |
| `apps/admin-coc/src/lib/admin-coc-route-gate.ts` | Two optional input fields and one early call into `lib/public-funnel/funnel-hosts.ts`; returns `null` for non-funnel hosts and paths, so existing decisions are unchanged | #394 (marketing operator access), #395 (deferred native funnel engine) |
| `apps/admin-coc/src/lib/public-site/marketing-paths.ts` | None (not edited) | #395, #392 |
| `apps/admin-coc/src/middleware.ts` | Passes the two funnel env values into the gate input | #394 |
| `apps/api/src/app.ts` | One import and one `register` | Not touched by the funnel PRs listed above |
| `apps/admin-coc/next.config.ts` | `headers()` for `/funnel/:path*` only (no-store, noindex, production CSP) | None found |

Related but separate: #395 ("native funnel engine, LAL-hosted funnel drafts") and #392/#387 (funnel
management and scheduling settings) concern LeadCapture-hosted funnels and operator settings. They
share the word "funnel" but no code path with this initiative. #395 is explicitly DEFERRED and is
not built upon.

## 2. Decisions recorded for Phase 1

1. `sa360_funnel` is a **synthetic placeholder** `client_account_id` for local development and
   tests only. No production `ClientAccount` row is created. Whether routing and reports treat
   it as unassigned supply (Phase 0 section 14, item 1) stays open for the integration phase.
2. Sam Hebda is the accountable technical owner. Workstream and designated agent ownership are in
   `docs/development/PARALLEL_AGENT_WORK.md`.
3. **Production attribution table writes are deferred.** Phase 1 writes nothing to Postgres. The
   proposed reuse for the integration phase is in section 3.
4. The Phase 0 architecture contract is the implementation source of truth.

## 3. Proposed reuse of existing attribution persistence (integration phase, not built)

No new attribution table. The funnel hands off a payload that existing code already understands:

| Funnel data | Existing home | Notes |
| --- | --- | --- |
| First-touch `fbclid`, `utm_*`, `campaign_id`, `adset_id`, `ad_id`, `source_platform` | `LeadAttribution` through `upsertLeadAttribution` in `apps/api/src/services/event-service.ts`, keyed by `leadUid` | `LeadAttribution` already has `firstTouchAt` and `latestTouchAt`. Gap: the `update` branch overwrites campaign columns on every call. A funnel lead calls it once at creation, but a later lifecycle event with different attribution would overwrite first touch. Decide before wiring whether funnel leads skip `upsertLeadAttribution` and rely on `SourceLeadEvent` plus `LeadProof` (Phase 0 section 14, item 7). |
| `campaignId`, `adsetId`, `adId` on proof | `LeadProof` through `extractLeadProofPacket` | Already reads `attribution.campaign_id`, `adset_id`, `ad_id`. Proven against the mock payload (acceptance 15). |
| `placement`, `site_source_name`, `funnel_key`, `funnel_version`, `brand_key`, `presentation_variant` | `SourceLeadEvent` normalized `routing` passthrough | No schema change; `lifecycleAttributionSchema` is `.strict()`. |
| Subsequent touch | `routing.subsequent_touch` in the same passthrough | Not a separate table. |
| Funnel analytics (`campaign_id`, `adset_id`, `ad_id`, `presentation_variant`) | Future `FunnelEvent.data` | Needs the Phase 0 section 10 migration. |

`fbclid`, `fbc`, and `fbp` stay pseudonymous identifiers: session and submitted lead only, purged
with abandoned-session contact data.

## 4. Deviations from the Phase 0 contract

Filled in as each PR lands. Each entry names the PR that introduced it and the reason.

| # | PR | Deviation | Reason |
| --- | --- | --- | --- |
| 1 | 2 | Subsequent touch is carried in the `routing` passthrough (`subsequent_touch`, `subsequent_touch_count`) rather than a second `attribution` block. | `lifecycleAttributionSchema` is strict and holds first touch only; widening it is a shared-schema change outside this lane. |
| 2 | 2 | The submission payload is `{ lifecycle, proofEnvelope }`. Proof keys (`consent`, `landing_page_url`, `ip_address`, `user_agent`, `submitted_at`, `source_lead_id`) live only in `proofEnvelope`. | `lifecycleEventSchema` is `.strict()` at the root, while `extractLeadProofPacket` reads those keys at the root. The lifecycle portion is still validated unchanged. |
| 3 | 2 | Progress is reported in coarse steps (multiples of 5, capped at 95 until completion). | A precise percentage would reveal how many branch-dependent steps remain. |
| 4 | 2 | Mock adapter idempotency memory is bounded to 1,000 keys. | The adapter is in-process and nothing durable exists in Phase 1. |
| 5 | 3 | Sessions live in an in-process repository behind a `FunnelSessionRepository` interface, not in Redis. Rate limiting is in-process too. | Phase 1 forbids new infrastructure and persistence. A restart drops sessions, and a second API replica would not share them. The Redis implementation is an integration-phase task; the interface already carries the TTL and compare-and-set semantics. |
| 6 | 4 | After the start redirect the URL is `/funnel/<key>?fs=1`, not a bare path. | `fs=1` is the redirect-loop guard: a request with no cookie and `fs` shows "cookies are required" instead of redirecting again. It carries no tracking value. Every later page URL is bare. |
| 7 | 4 | The public pages render inside the existing Admin C.O.C. root layout (fonts, `<html>`), not a dedicated root layout. | A second root layout would restructure the app tree. The funnel page ships no client JavaScript of its own; the shared Next runtime is the only script. |
| 8 | 4 | `Set-Cookie` is built through `NextResponse.cookies`, so it includes `Expires` as well as `Max-Age`, and `SameSite=lax` in lower case. | Framework serialization; semantics are identical. |
| 9 | 4 | One PR 2 test value changed (`attribution-capture.test.ts`): a 15-digit numeric campaign id became `9001`. | Acceptance criterion 16 allows only clearly synthetic ids in tests. The test only checks the numeric-versus-other classification. |

## 5. Run it locally

Everything below uses `127.0.0.1` Postgres/Redis already provisioned by the environment. The
engine itself touches neither. Use any 32+ character string as the shared key.

```bash
# terminal 1: private engine API (port 3101)
cd apps/api
export PORT=3101 SA360_FUNNEL_ENGINE_ENABLED=true \
  SA360_FUNNEL_ENGINE_KEY=local-poc-funnel-engine-key-0123456789abcdef
unset SA360_FUNNEL_SUBMISSION_MODE          # mock is the only mode; any other value fails closed
pnpm exec tsx src/server.ts

# terminal 2: public renderer (port 3100)
pnpm build:admin-coc
cd apps/admin-coc
export SA360_FUNNEL_ENGINE_ENABLED=true \
  SA360_FUNNEL_ENGINE_KEY=local-poc-funnel-engine-key-0123456789abcdef \
  SA360_FUNNEL_ENGINE_URL=http://127.0.0.1:3101 \
  SA360_PUBLIC_FUNNEL_HOSTS=fex-demo.localhost,localhost,127.0.0.1
pnpm exec next start -p 3100 -H 127.0.0.1
```

| Variable | Where | Purpose |
| --- | --- | --- |
| `SA360_FUNNEL_ENGINE_ENABLED=true` | API and admin-coc | Master switch. Anything else, including unset, means 404 everywhere. |
| `SA360_FUNNEL_ENGINE_KEY` | API and admin-coc (server only) | Shared secret, at least 32 characters, sent as `x-sa360-funnel-key`. |
| `SA360_FUNNEL_ENGINE_URL` | admin-coc (server only) | Base URL of the API. |
| `SA360_PUBLIC_FUNNEL_HOSTS` | admin-coc | Comma-separated hosts treated as funnel hosts. Admin, portal, and buyer routes return 404 on them. |
| `SA360_FUNNEL_SUBMISSION_MODE` | API | Unset or `mock`. Any other value throws at startup when the engine is enabled. |

Demo URLs (`*.localhost` resolves to loopback in Chrome and curl; no hosts-file edit needed):

| Scenario | URL |
| --- | --- |
| A. Direct, unattributed | `http://fex-demo.localhost:3100/` |
| B. Campaign match (`burial-cost` copy) | `http://fex-demo.localhost:3100/?utm_source=facebook&utm_campaign=syn_fex_burial&campaign_id=syn_cmp_fex_burial_01&adset_id=syn_ads_fex_6079_01&ad_id=syn_ad_fex_burial_v1&placement=fb_feed&fbclid=syn_fbclid_0001` |
| C. Ad-level override (`family-protection` copy) | B with `ad_id=syn_ad_fex_family_v2` |
| D. Unknown campaign | `http://fex-demo.localhost:3100/?campaign_id=syn_cmp_unknown_99` |
| E. Unresolved macros | `http://fex-demo.localhost:3100/?campaign_id={{campaign.id}}&ad_id={{ad.id}}` |
| F. `fbclid` only | `http://fex-demo.localhost:3100/?fbclid=syn_fbclid_0002` |

Synthetic ZIPs: `30301` (GA), `75201` (TX), `43215` (OH) are available; `10001` (NY) and `90001`
(CA) are unavailable; `00000` cannot be resolved. Choose `Replacing coverage I already have` to
see the conditional follow-up question. The consent button needs about 1.5 seconds on the consent
screen before it is accepted (anti-bot dwell time); an earlier submit is rejected with a message.

## 6. Verification performed

All runs are local. Nothing contacted Meta, Zapier, Juiced, GHL, or any other external service.

### 6.1 Automated

| Suite | Result |
| --- | --- |
| Funnel engine, internal routes, and auth (`apps/api`) | 222 / 222 pass |
| Shared view guard and ZIP helpers (`packages/shared`) | 30 / 30 pass |
| New admin-coc funnel tests (host gate, client, handlers, components, headers) | 62 / 62 pass |
| `pnpm --filter @sa360/admin-coc lint` | exit 0 (existing warnings only, none in funnel files) |
| `pnpm --filter @sa360/admin-coc build` | exit 0; funnel routes build as dynamic, `/funnel/[funnelKey]` page weighs 413 B on top of the shared runtime |
| `tsc --noEmit` for `apps/api` | exit 0 |
| `tsc --noEmit` for `apps/admin-coc` | 178 errors before and after; all in pre-existing test files, none in funnel files |

Full-suite regression results are recorded in section 8.

### 6.2 Browser and network (headless Chrome against production builds)

120 scripted checks (79 flow, 21 security and network, 20 layout), all passing. They
covered scenarios A to I, direct visits, a hand-typed `fbclid`, tracking removed mid-flow, invalid
and unavailable ZIPs, out-of-range age, the conditional follow-up, back with prefill, changing an
earlier answer, refresh and resume, a second visitor, a forged cookie, skip-ahead and premature
submit posts, cross-origin and non-form posts, stale revisions, consent unchecked, duplicate
completion, JavaScript disabled, cookies blocked, a start flood (429 with `Retry-After`), a crawler
user agent, mobile (390 by 844) and desktop (1280 by 800) with no horizontal scroll and tap targets
of at least 40 px.

| Property | Evidence |
| --- | --- |
| Flags default off | Production build with no env: `/funnel/default`, `/funnel/fex-poc`, `/funnel/default/start` return 404. API without the flag: `POST /internal/funnel/v1/sessions` returns 404. With the flag but no key: 401. |
| No private graph in responses, HTML, or bundles | Step 1 HTML and every response were scanned for step keys, option values, ZIP lists, campaign ids, variant keys, the engine key, and header names: none. `.next/static` was searched for the same strings: none. No `.map` files are published. |
| No tracking after landing | After the start redirect no URL, cookie, hidden field, `localStorage`, or `sessionStorage` contains `fbclid`, `campaign_id`, `adset_id`, or `ad_id`. |
| Session cookie | `HttpOnly`, `SameSite=Lax`, `Path=/funnel`, host-only, `Secure` over HTTPS (unit tested). |
| Session isolation | A second visitor starts at step 1; a forged 43-character cookie restarts the flow; sessions on one URL get their own presentation. |
| No cache leakage | Funnel pages and redirects send `no-store, private`, `noindex`, no `ETag`, a same-origin-only CSP. |
| No skipping | A post for `coverage_amount` while on `zip`, and a consent submit before contact, leave the visitor on step 1. |
| Mock completion has no side effects | Before and after a completed funnel: zero changes across all 159 Postgres tables (`pg_stat_user_tables`), zero Redis keys, no delivery, GHL, Meta, or Zapier lines in the API log. The import-closure and runtime network-patch tests in `funnel-isolation.test.ts` enforce the same in CI. |
| Other surfaces | On a funnel host `/portal`, `/login`, `/get-started`, `/action-center`, `/staff`, `/api/client-portal/me`, `/dev`, `/admin` all return 404. |

### 6.3 Attribution scenarios A to I

| # | Scenario | Observed |
| --- | --- | --- |
| A | No parameters | Default copy; full flow completes |
| B | Campaign match | `burial-cost` headline; same steps; no tracking in URL afterwards |
| C | Ad-level override | `family-protection` headline (ad beats campaign) |
| D | Unknown campaign id | Default copy |
| E | Unresolved macros | Default copy; page renders normally |
| F | `fbclid` only | Default copy; no privilege (an unavailable ZIP stays unavailable) |
| G | Hostile input (`<script>`, 2,000-character value, `email=`) | Page renders 200 with default copy; values never echoed |
| H | Crawler user agent and different IP on B | Identical headline, questions, and options to a normal visitor |
| I | B then reload with C's query | Resumes at the same step, keeps B's copy, second query stripped from the URL |

Retained fields, `droppedKeys`, `unrecognizedKeys`, and `lastObserved` for each scenario are
asserted in `attribution-capture.test.ts` and `funnel-submission.test.ts`; the browser run proves
the visitor-facing half.

## 7. Acceptance matrix (Phase 0 section 11)

| # | Criterion | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Flag unset: internal routes 404, `/funnel/**` renders nothing | Pass | `internal-funnel.routes.test.ts`, `funnel-hosts.test.ts`, `admin-coc-route-gate.funnel.test.ts`; flag-off servers return 404 (6.2) |
| 2 | No-parameter visitor completes steps 1 to 6 | Pass | Browser scenario A |
| 3 | Same steps with all tracking keys; only allowlisted copy differs | Pass | Browser B, C; `flow-invariance.test.ts` |
| 4 | Flow invariant for IP, user agent, crawler, referrer | Pass | `flow-invariance.test.ts`; browser H |
| 5 | Unavailable ZIP and out-of-range age reach truthful disqualification | Pass | Browser (NY, CA, under 50); `step-machine.test.ts` |
| 6 | Back pre-fills; changing an earlier answer re-evaluates branching | Pass | Browser conditional follow-up check; `step-machine.test.ts` |
| 7 | Resume within TTL; new session after expiry | Pass | Browser refresh; repository and route tests (expired token returns 410, page restarts via `/start`) |
| 8 | Stale or double submit returns 409 or the same result; adapter called once | Pass | `internal-funnel.routes.test.ts`, `funnel-submission.test.ts`; browser duplicate post |
| 9 | Payload passes `lifecycleEventSchema` and carries proof keys | Pass | `funnel-submission.test.ts`; sample in section 9 |
| 10 | No DB rows, queue jobs, or outbound calls | Pass | `funnel-isolation.test.ts`; DB and Redis diff (6.2) |
| 11 | Browser receives only `FunnelStepView` | Pass | `view-model.test.ts`, `public-funnel-view.test.ts`, `funnel-engine-http.test.ts` (leaky response rejected); bundle and response scan |
| 12 | Works with JavaScript disabled | Pass | Browser no-JS run |
| 13 | Scenarios A to I yield stated variants and key lists | Pass | Section 6.3 |
| 14 | No tracking ids in URL, cookie, hidden field, or storage after step 1 | Pass | Browser checks; the only residual query key is `fs=1` (deviation 6) |
| 15 | Scenario B payload matches the example; `extractLeadProofPacket` yields the same ids | Pass | `funnel-submission.test.ts`; sample in section 9 |
| 16 | Only `syn_` identifiers; no Meta, Zapier, or ad API calls | Pass | Repository search (deviation 9); isolation test forbids the fragments |
| 17 | API tests, admin-coc tests and lint, and `pnpm build` pass | Partial | Build and lint pass. Every funnel test passes. The full suites contain failures that are identical on `master` (section 8); I did not hide or change them. |

## 8. Regression results and known pre-existing failures

| Command | Result |
| --- | --- |
| `pnpm --filter @sa360/api test` (full suite, local `sa360_test`) | 4,653 tests, 4,616 pass, 35 fail. All 35 also fail on a clean `master` checkout: the 20 failing files were rerun there (137 tests, the same 35 failures, same test names). They sit in areas this work does not touch (staff assertion and permissions, client campaign registry migration guards, lead orders, consumer age, company sheets, PPL fulfillment, lead inventory, bulk import mappings). None is a funnel test. |
| `pnpm --filter @sa360/admin-coc test` | 1,995 tests, 1,980 pass, 15 fail. 14 fail identically with this branch's changes stashed (buyer order form, campaign manager guard, privileged handlers, onboarding access guard). The 15th, `campaign-manager.test.tsx` "creating and editing send the registry command", is intermittent: it failed in the full run and in one of two isolated runs, and it generates random UUIDs the assertion compares. It does not import any funnel file. |
| `pnpm --filter @sa360/admin-coc lint` | exit 0 |
| `pnpm build` | exit 0 (4 of 4 tasks). With the default Node heap the API type check runs out of memory on this VM (exit 134); `NODE_OPTIONS=--max-old-space-size=8192` fixes it. |

Per the repository rules no failing test was skipped, weakened, or deleted. Fixing the 35 plus 14
pre-existing failures is outside this initiative and belongs to the lanes that own those areas;
they need triage before the stack can show a green full-suite check.

## 9. Sanitized example payloads

Session response for scenario B step 1 (`POST /internal/funnel/v1/sessions`, token redacted).
This is the only data the browser layer ever receives:

```json
{
  "sessionToken": "<43-char opaque token, HttpOnly cookie only>",
  "expiresAt": "2026-12-17T20:58:25.357Z",
  "view": {
    "revision": 0,
    "brand": {
      "displayName": "Demo Senior Benefits",
      "legalEntityName": "Demo Senior Benefits LLC (synthetic)",
      "theme": {
        "primaryColor": "#1f4e79",
        "accentColor": "#b8641a",
        "fontFamily": "system"
      },
      "privacyPolicyUrl": "/funnel/fex-poc/legal/privacy",
      "termsUrl": "/funnel/fex-poc/legal/terms"
    },
    "presentation": {
      "headline": "Help cover the cost of a funeral so your family does not have to",
      "subheadline": "See final expense options built around burial and funeral costs.",
      "offerBullets": [
        "Plans for funeral and burial costs",
        "Takes about two minutes",
        "No obligation"
      ]
    },
    "progress": {
      "percent": 0
    },
    "canGoBack": false,
    "status": "active",
    "step": {
      "key": "zip",
      "type": "zip",
      "prompt": "What is your ZIP code?",
      "helpText": "We use this to check availability in your area."
    }
  }
}
```

Completion payload for scenario B followed by a reload with scenario C's query (lifecycle part,
as handed to the mock adapter; the adapter validates it with `lifecycleEventSchema` and keeps
only a redacted summary). Contact values are synthetic:

```json
{
  "schema_version": "MASTER 2.0",
  "client_account_id": "sa360_funnel",
  "contact": {
    "lead_uid": "funnel_sess_test_0001",
    "first_name": "Pat",
    "last_name": "Example",
    "email": "pat.example@example.test",
    "phone_e164": "+14045550123",
    "phone_digits": "4045550123",
    "state": "GA",
    "zip": "30301",
    "country": "US"
  },
  "attribution": {
    "source_platform": "facebook",
    "source_type": "first_party_funnel",
    "campaign_id": "syn_cmp_fex_burial_01",
    "adset_id": "syn_ads_fex_6079_01",
    "ad_id": "syn_ad_fex_burial_v1",
    "fbclid": "syn_fbclid_0001",
    "utm_source": "facebook",
    "utm_campaign": "syn_fex_burial"
  },
  "state": {
    "lead_type": "Final Expense Web Form",
    "lifecycle_stage": "NEW",
    "routing_status": "RECEIVED"
  },
  "event": {
    "event_uuid": "funnel-sess_test_0001",
    "event_name_internal": "lead_created",
    "event_name_meta": "Lead",
    "event_time_unix": 1797260401,
    "send_to_meta": false
  },
  "routing": {
    "niche_key": "final_expense",
    "placement": "fb_feed",
    "funnel_key": "fex-poc",
    "funnel_version": "1",
    "funnel_config_hash": "db6bc46db4dc45ddfcc7c5d2b1e5f16b2d69522100c59104965dfe7952e3f879",
    "brand_key": "demo-senior-benefits",
    "presentation_variant": "burial-cost",
    "lead_type_key": "final_expense_web_form",
    "submission_mode": "mock",
    "subsequent_touch": {
      "observed_at": "2026-12-14T15:00:01.501Z",
      "fbclid": "syn_fbclid_0001",
      "utm_source": "facebook",
      "utm_campaign": "syn_fex_burial",
      "campaign_id": "syn_cmp_fex_burial_01",
      "adset_id": "syn_ads_fex_6079_01",
      "ad_id": "syn_ad_fex_family_v2",
      "placement": "fb_feed"
    },
    "subsequent_touch_count": 1
  },
  "lead_details": {
    "coverage_amount": "10k_15k",
    "niche": {
      "age_range": "70-79",
      "coverage_objective": "burial_funeral"
    }
  }
}
```

`extractLeadProofPacket` on the proof envelope yields `campaignId: syn_cmp_fex_burial_01`,
`adsetId: syn_ads_fex_6079_01`, `adId: syn_ad_fex_burial_v1`, `sourceType: first_party_funnel`, and
the synthetic consent version `synthetic-fex-poc-consent-v1`. It also reports
`proofStatus: PROOF_ATTACHED` with missing reasons for `formReference`, privacy policy version, and
terms version, which the integration phase must supply.

## 10. Recommended design integration points

The renderer is deliberately plain so a designer can restyle it without touching behavior:

| Surface | File | Notes |
| --- | --- | --- |
| Brand colors, logo, font family | `FunnelBrandView.theme` from the brand config in `fex-poc.v1.ts` | Only plain hex colors reach style attributes (`safeColor`). Add a logo by allowing `theme.logoUrl` through the shared guard and rendering it in `funnel-shell.tsx`. |
| Page chrome | `components/public-funnel/funnel-shell.tsx` | Header, two-column hero and form layout, footer. |
| Question widgets | `components/public-funnel/step-form.tsx` | One component per step type (`zip`, `single_choice`, `contact`, `consent`). All forms are plain POSTs that work without JavaScript; progressive enhancement can wrap them without changing the contract. |
| Outcome pages | `components/public-funnel/outcome-card.tsx` | Completion and disqualification copy comes from the config, not the component. |
| Campaign copy | `presentation.variants` in the funnel config | Allowlisted fields only: headline, subheadline, hero image, bullets. |
| Legal pages | `app/funnel/[funnelKey]/legal/[doc]/page.tsx` | Synthetic placeholders. Replace with approved text and set the consent text hash accordingly. |

Constraints a design must keep: every legitimate visitor gets the same questions; no state in the
browser; no tracking values in URLs; copy stays server-side; keep the hidden `stepKey` and
`revision` fields, the honeypot, and the unchecked consent box.

## 11. Known limitations

### Production activation blockers

Merging Phase 1 is safe only because every flag defaults off and no production environment sets
`SA360_FUNNEL_ENGINE_ENABLED`, `SA360_FUNNEL_ENGINE_KEY`, `SA360_FUNNEL_ENGINE_URL`, or
`SA360_PUBLIC_FUNNEL_HOSTS`. The items below must be closed, and separately authorized, before any
of those variables is set on a production component. None of them is closed by this release.

- **B1. Spoofable client IP.** The start and mutation rate limits key on the first
  `x-forwarded-for` entry (`apps/admin-coc/src/lib/public-funnel/funnel-request.ts`,
  `apps/api/src/routes/internal-funnel.ts`), which a client can set. Use the platform-set
  `do-connecting-ip` header, as `apps/admin-coc/src/lib/meta-reviewer-rate-limit.ts` already does,
  and carry only that value to the engine.
- **B2. In-memory sessions.** `InMemoryFunnelSessionRepository` loses every session on a restart or
  rolling deploy and diverges across replicas. A Redis-backed repository behind the existing
  interface is required.
- **B3. In-memory, non-distributed rate limiting.** `InMemoryFunnelRateLimiter` is per process, so
  limits multiply with replicas and reset on restart. A shared limiter is required.
- **B4. Public exposure of the engine API.** Once the flag is on, `/internal/funnel/v1/*` on the
  public API host is protected only by the shared key. Route the renderer to it over the internal
  address or restrict the path at ingress.
- **B5. Placeholder legal text, consent evidence fields, geo data, and brand assets** (items 2, 5,
  and 6 below).

1. Sessions and rate limits are in memory (deviation 5). A restart ends every session, and two API
   replicas would disagree. Redis-backed implementations are an integration-phase task.
2. The synthetic geo provider is a fixed ZIP-to-state table. Real availability, licensing, and
   ZIP resolution are out of scope.
3. The start rate limit (30 per minute per forwarded IP) responds with a plain-text 429 page. A
   branded page is a design task.
4. `x-forwarded-for` is trusted only for rate limiting and recorded as unverified evidence. Real
   deployments must set the trusted proxy depth.
5. Consent evidence has no form reference, privacy policy version, or terms version yet (section
   9). These are required before the payload can reach routing.
6. The legal pages are placeholders and make no commitments.
7. No analytics persistence: `FunnelEvent` rows need the Phase 0 section 10 migration, which Phase
   1 may not create.
8. Per-IP rate limiting and the 1.5-second consent dwell can reject a legitimate user behind a
   shared NAT or an assistive tool that submits instantly. The message tells them to retry.
9. The root `/` rewrite and the `/funnel/default` alias apply only to hosts listed in
   `SA360_PUBLIC_FUNNEL_HOSTS`; `localhost` and `127.0.0.1` are included in the local demo only.

## 12. Boundary

Phase 1 stops here. Not done, and not authorized: merging any PR, persistence or migrations, Redis
session storage, distribution, deployment, a real GHL, Meta, Zapier, or Juiced call, real leads,
advertising changes, changes to legacy CRM features, or any administrative funnel builder.
