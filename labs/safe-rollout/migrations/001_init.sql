CREATE TABLE IF NOT EXISTS runs (
  run_id UUID PRIMARY KEY, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS safe_rollout_runs_expiry ON runs(expires_at);
CREATE TABLE IF NOT EXISTS flags (
  run_id UUID NOT NULL REFERENCES runs ON DELETE CASCADE, name TEXT NOT NULL,
  percent INT NOT NULL CHECK (percent BETWEEN 0 AND 100),
  killed BOOLEAN NOT NULL DEFAULT false, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by TEXT NOT NULL CHECK (updated_by IN ('operator','auto-rollback')), PRIMARY KEY (run_id,name)
);
CREATE TABLE IF NOT EXISTS flag_audit (
  id BIGSERIAL PRIMARY KEY, run_id UUID NOT NULL REFERENCES runs ON DELETE CASCADE, name TEXT NOT NULL,
  old_percent INT NOT NULL CHECK (old_percent BETWEEN 0 AND 100),
  new_percent INT NOT NULL CHECK (new_percent BETWEEN 0 AND 100), killed BOOLEAN NOT NULL,
  actor TEXT NOT NULL CHECK (actor IN ('operator','auto-rollback')),
  reason TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS safe_rollout_audit_run ON flag_audit(run_id,id);
CREATE TABLE IF NOT EXISTS shops (
  run_id UUID NOT NULL REFERENCES runs ON DELETE CASCADE, shop TEXT NOT NULL, PRIMARY KEY (run_id,shop)
);
CREATE TABLE IF NOT EXISTS shop_tokens (
  run_id UUID NOT NULL, shop TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('legacy','expiring')),
  legacy_token_enc BYTEA, access_token_enc BYTEA, access_expires_at TIMESTAMPTZ,
  refresh_token_enc BYTEA, refresh_expires_at TIMESTAMPTZ, token_version INT NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK (status IN ('active','needs_reauth','migration_pending','migration_failed')),
  legacy_delete_after TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id,shop), FOREIGN KEY (run_id,shop) REFERENCES shops ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS migration_attempts (
  id BIGSERIAL PRIMARY KEY, run_id UUID NOT NULL REFERENCES runs ON DELETE CASCADE, shop TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('exchanged','verified','verify_failed','replayed','failed','skipped_not_in_rollout','halted')),
  detail TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS safe_rollout_attempt_run ON migration_attempts(run_id,id);
CREATE TABLE IF NOT EXISTS run_metrics (
  run_id UUID PRIMARY KEY REFERENCES runs ON DELETE CASCADE,
  flag_on INT NOT NULL DEFAULT 0, flag_off INT NOT NULL DEFAULT 0, provider_ok INT NOT NULL DEFAULT 0,
  provider_rejected INT NOT NULL DEFAULT 0, refresh_calls INT NOT NULL DEFAULT 0, refresh_waited INT NOT NULL DEFAULT 0,
  refresh_failed_retryable INT NOT NULL DEFAULT 0, reauth_required INT NOT NULL DEFAULT 0,
  stale_write_skipped INT NOT NULL DEFAULT 0, migrated INT NOT NULL DEFAULT 0, verify_failed INT NOT NULL DEFAULT 0,
  replayed INT NOT NULL DEFAULT 0, migration_failed INT NOT NULL DEFAULT 0, auto_rollbacks INT NOT NULL DEFAULT 0,
  halted INT NOT NULL DEFAULT 0
);
