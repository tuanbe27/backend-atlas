-- Apply to a session; tune for the workload before using in production.
SET statement_timeout = '150ms';
-- Protect against idle transactions holding locks; does not limit active queries.
SET idle_in_transaction_session_timeout = '500ms';
