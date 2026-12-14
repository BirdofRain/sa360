# SA360 Dynamic Funnel Engine — Phase 1 implementation record

Status: **In progress** (local, flag-gated proof of concept). Source of truth for behavior is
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
| `apps/admin-coc/src/lib/admin-coc-route-gate.ts` | One early call into `lib/public-funnel/funnel-route-gate.ts` | #394 (marketing operator access), #395 (deferred native funnel engine) |
| `apps/admin-coc/src/lib/public-site/marketing-paths.ts` | None (not edited) | #395, #392 |
| `apps/admin-coc/src/middleware.ts` | None (not edited) | #394 |
| `apps/api/src/app.ts` | One import and one `register` | Not touched by the funnel PRs listed above |
| `apps/admin-coc/next.config.ts` | Funnel response headers | None found |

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
