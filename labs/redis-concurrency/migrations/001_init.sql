CREATE TABLE IF NOT EXISTS runs (
  run_id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS shop_orders (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  shop text NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shop_orders_run_shop ON shop_orders (run_id, shop);

CREATE TABLE IF NOT EXISTS shop_sync_state (
  run_id uuid NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  shop text NOT NULL,
  inventory_version integer NOT NULL DEFAULT 0,
  synced_by text,
  last_fence bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, shop)
);

CREATE TABLE IF NOT EXISTS sync_runs (
  id bigserial PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  shop text NOT NULL,
  owner text NOT NULL,
  fence bigint NOT NULL,
  status text NOT NULL CHECK (status IN ('running', 'applied', 'rejected_stale_fence', 'lock_busy')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX IF NOT EXISTS sync_runs_run_shop ON sync_runs (run_id, shop);

CREATE TABLE IF NOT EXISTS run_metrics (
  run_id uuid PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  cache_hit integer NOT NULL DEFAULT 0,
  cache_miss integer NOT NULL DEFAULT 0,
  db_queries integer NOT NULL DEFAULT 0,
  cache_set integer NOT NULL DEFAULT 0,
  invalidated integer NOT NULL DEFAULT 0,
  rebuild_lock_acquired integer NOT NULL DEFAULT 0,
  rebuild_wait integer NOT NULL DEFAULT 0,
  lock_acquired integer NOT NULL DEFAULT 0,
  lock_busy integer NOT NULL DEFAULT 0,
  release_not_owner integer NOT NULL DEFAULT 0,
  fence_rejected integer NOT NULL DEFAULT 0,
  rate_allowed integer NOT NULL DEFAULT 0,
  rate_limited integer NOT NULL DEFAULT 0
);
