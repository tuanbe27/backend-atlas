CREATE TABLE IF NOT EXISTS runs (
  run_id uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  ready boolean NOT NULL DEFAULT false,
  last_relay text
);
CREATE UNIQUE INDEX IF NOT EXISTS run_prefix ON runs (left(run_id::text, 8));

CREATE TABLE IF NOT EXISTS orders (
  run_id uuid REFERENCES runs ON DELETE CASCADE,
  order_id uuid, shop text NOT NULL, status text NOT NULL,
  total_cents integer NOT NULL, version integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (run_id,order_id)
);
CREATE TABLE IF NOT EXISTS outbox (
  id bigserial PRIMARY KEY, run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  event_id uuid NOT NULL UNIQUE, aggregate_id uuid NOT NULL, event_type text NOT NULL,
  payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  published_at timestamptz, attempts integer NOT NULL DEFAULT 0, last_error text
);
CREATE INDEX IF NOT EXISTS pending ON outbox (run_id,id) WHERE published_at IS NULL;
CREATE TABLE IF NOT EXISTS processed_events (
  run_id uuid REFERENCES runs ON DELETE CASCADE, consumer text, event_id uuid,
  PRIMARY KEY(run_id,consumer,event_id)
);
CREATE TABLE IF NOT EXISTS order_projection (
  run_id uuid REFERENCES runs ON DELETE CASCADE, order_id uuid,
  shop text NOT NULL, status text NOT NULL, total_cents integer NOT NULL, version integer NOT NULL,
  last_event_id uuid NOT NULL, applied_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(run_id,order_id)
);
CREATE TABLE IF NOT EXISTS shop_totals (
  run_id uuid REFERENCES runs ON DELETE CASCADE, shop text,
  order_count integer NOT NULL, total_cents bigint NOT NULL, PRIMARY KEY(run_id,shop)
);
CREATE TABLE IF NOT EXISTS dlt_records (
  run_id uuid REFERENCES runs ON DELETE CASCADE, event_id uuid,
  source_partition integer NOT NULL, source_offset bigint NOT NULL, attempts integer NOT NULL,
  error text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(run_id,event_id)
);
CREATE TABLE IF NOT EXISTS run_metrics (
  run_id uuid PRIMARY KEY REFERENCES runs ON DELETE CASCADE,
  orders_written integer NOT NULL DEFAULT 0,
  outbox_published integer NOT NULL DEFAULT 0,
  outbox_publish_failed integer NOT NULL DEFAULT 0,
  relay_failovers integer NOT NULL DEFAULT 0,
  messages_consumed integer NOT NULL DEFAULT 0,
  projection_applied integer NOT NULL DEFAULT 0,
  duplicate_skipped integer NOT NULL DEFAULT 0,
  stale_skipped integer NOT NULL DEFAULT 0,
  version_gap integer NOT NULL DEFAULT 0,
  consumer_retries integer NOT NULL DEFAULT 0,
  dlt_written integer NOT NULL DEFAULT 0,
  rebalances integer NOT NULL DEFAULT 0,
  tombstones_published integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS faults (
  run_id uuid REFERENCES runs ON DELETE CASCADE, name text, value text NOT NULL,
  remaining integer NOT NULL, PRIMARY KEY (run_id,name)
);
