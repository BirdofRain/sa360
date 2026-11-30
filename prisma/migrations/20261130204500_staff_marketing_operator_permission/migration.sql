-- Marketing operator permission.
--
-- Adds the marketing_operator StaffPermissionKey value.
-- Does not insert a StaffPrincipal, bind a Google subject, or grant any permission.
-- Does not alter Admin C.O.C. sessions, portal sessions, observer sessions,
-- Meta reviewer sessions, or team invitation rows.
--
-- This script owns its transaction. BEGIN is the first statement and COMMIT is
-- the last. The new StaffPermissionKey value is not used in this transaction.
-- StaffPermission_one_effective_grant_key already covers every permission key.
-- Do not drop that index.

BEGIN;

SET LOCAL lock_timeout = '3s';

ALTER TYPE "StaffPermissionKey" ADD VALUE IF NOT EXISTS 'marketing_operator';

COMMIT;
