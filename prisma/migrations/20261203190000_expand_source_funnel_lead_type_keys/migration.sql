-- Expand the SourceFunnel Lead Type check to the shared campaign catalog.
--
-- Additive. Existing rows stay valid: the new list is a superset of
-- vet_web_form, nurse_web_form, and trucker_web_form. NULL stays allowed.
-- No backfill and no rewrite of SourceLeadEvent history.
--
-- Deploy before the API that accepts the new keys. The previous API build
-- still writes only the original three keys, which remain allowed.
--
-- Rollback: drop these checks and restore the previous three-key checks
-- only after every vet_mortgage_web_form, mortgage_web_form,
-- final_expense_web_form, health_web_form, and iul_web_form value has been
-- cleared. Restoring the old check while a new key is stored will fail.

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TABLE "SourceFunnel" DROP CONSTRAINT "SourceFunnel_leadTypeKey_chk";
ALTER TABLE "SourceFunnel"
  ADD CONSTRAINT "SourceFunnel_leadTypeKey_chk"
  CHECK (
    "leadTypeKey" IS NULL
    OR "leadTypeKey" IN (
      'vet_web_form',
      'vet_mortgage_web_form',
      'mortgage_web_form',
      'final_expense_web_form',
      'nurse_web_form',
      'trucker_web_form',
      'health_web_form',
      'iul_web_form'
    )
  );

ALTER TABLE "SourceFunnelLeadTypeAudit" DROP CONSTRAINT "SourceFunnelLeadTypeAudit_previousKey_chk";
ALTER TABLE "SourceFunnelLeadTypeAudit"
  ADD CONSTRAINT "SourceFunnelLeadTypeAudit_previousKey_chk"
  CHECK (
    "previousKey" IS NULL
    OR "previousKey" IN (
      'vet_web_form',
      'vet_mortgage_web_form',
      'mortgage_web_form',
      'final_expense_web_form',
      'nurse_web_form',
      'trucker_web_form',
      'health_web_form',
      'iul_web_form'
    )
  );

ALTER TABLE "SourceFunnelLeadTypeAudit" DROP CONSTRAINT "SourceFunnelLeadTypeAudit_nextKey_chk";
ALTER TABLE "SourceFunnelLeadTypeAudit"
  ADD CONSTRAINT "SourceFunnelLeadTypeAudit_nextKey_chk"
  CHECK (
    "nextKey" IS NULL
    OR "nextKey" IN (
      'vet_web_form',
      'vet_mortgage_web_form',
      'mortgage_web_form',
      'final_expense_web_form',
      'nurse_web_form',
      'trucker_web_form',
      'health_web_form',
      'iul_web_form'
    )
  );

COMMIT;
