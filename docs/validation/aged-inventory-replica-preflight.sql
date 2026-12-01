BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL lock_timeout = '2s';
SET LOCAL idle_in_transaction_session_timeout = '30s';

SELECT
  current_setting('transaction_read_only') AS transaction_read_only,
  current_setting('server_version') AS server_version,
  pg_is_in_recovery() AS is_physical_replica,
  current_database() IS NOT NULL AS database_resolved,
  CURRENT_TIMESTAMP AS evaluated_at;

ROLLBACK;
