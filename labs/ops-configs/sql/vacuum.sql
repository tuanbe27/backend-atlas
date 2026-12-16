-- Deliberate maintenance operation, not a replacement for autovacuum.
-- Substitute the real table name; run outside a transaction block.
VACUUM lab_churn;
