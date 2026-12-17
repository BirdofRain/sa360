# B01 and B02 compatibility

Reviewed against draft PR heads, not merged into this branch.

| | B01 #387 | B02 #388 | This branch |
| --- | --- | --- | --- |
| Head | `54177ac8a9f0f231137a6acc776737dc61e42cf0` | `d6e396e320e677ba61bdfe1db01d8d85595cb672` | `feat/w49-funnel-management` |
| Base | `7d7dcc8e` | `7d7dcc8e` | `7d7dcc8e` |
| Contract | `lal_funnel_operator_settings_v1` | `landing_content_v1` | `funnel_management_v1` |
| Flag | `SA360_FUNNEL_OPERATOR_SETTINGS_ENABLED` | `SA360_LANDING_CONTENT_PUBLISHED_ENABLED` | `SA360_FUNNEL_MANAGEMENT_CATALOG_ENABLED` |
| Store | `SourceFunnelOperatorSettings` | `AdminRuntimeSetting` key `marketing.landing_page.aged_vet_leads` | None |

This branch does not modify either head and does not merge either PR.

## Shared files

`git diff` against the two branches shows these overlaps with master files this branch also edits:

| File | Other branch | Resolution when all three land |
| --- | --- | --- |
| `packages/shared/src/index.ts` | B01 adds `funnel-operator-settings-contract.js`. B02 adds `landing-content.js`. | Keep all three exports, including `funnel-management.js`. |
| `packages/shared/package.json` | B02 appends `landing-content.test.ts` to the test script. | Keep both new test files. |
| `apps/api/src/app.ts` | B01 registers operator settings. B02 registers landing content. | Keep all three registrations. They sit in different blocks and should merge. |
| `apps/admin-coc/src/lib/nav.ts` | B02 adds "Landing content". | Keep both "Landing content" and "Funnel management". |
| `apps/admin-coc/src/lib/page-meta.ts` | B02 adds `/marketing/landing`. | Keep both prefixes. They do not prefix-match each other. |

No file owned by B01's settings service or B02's landing editor is edited here. `prisma/schema.prisma` is not edited.

## Behavior boundaries

- Scheduling URLs are not saved here. The planner can carry an unpublished `https` draft and labels it delegated to B01.
- Aged Vet copy is not saved here. The briefing tells operators to use B02's editor for that page.
- B02's public flag is untouched. `/get-started` is unchanged.
- B01's public `GET /public/v1/funnel-operator-settings` is not registered on this branch because that route does not exist on master.
- Intake and routing code are unchanged. A planned duplicate does not create a `SourceFunnel`, so it cannot match `resolveConfirmedLeadCaptureSourceAssociation` and cannot start delivery.

## Test database

B01's integration test on #387 writes through Prisma when `SA360_TEST_DATABASE_URL` is set, and it does not compare that URL with `DATABASE_URL` before the write. On the official `pnpm --filter @sa360/api test` command, `installTestDatabaseUrlLock` already replaces `DATABASE_URL`. A file run outside that hook can still see a general `DATABASE_URL` of `sa360` while the skip flag is true.

`assertExplicitTestDatabaseTarget` in `apps/api/src/lib/safe-test-database-url.ts` requires the explicit test URL, checks host, port, and database name, and throws if `DATABASE_URL` points somewhere else. It does not return credentials. B01 should call it at the start of `before`, before `prisma.sourceFunnel.create`. This branch's new routes are injected in tests and do not write.
