CREATE EXTENSION IF NOT EXISTS timescaledb;
CREATE SCHEMA IF NOT EXISTS warehouse;

CREATE TABLE IF NOT EXISTS runs (
  run_id uuid PRIMARY KEY, expires_at timestamptz NOT NULL, ready boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(), max_seen timestamptz, watermark timestamptz, submitted integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS run_prefix ON runs (left(run_id::text, 8));

-- A hypertable's unique indexes must include time. Keep the actual inbox separate.
CREATE TABLE IF NOT EXISTS event_keys (
  run_id uuid REFERENCES runs ON DELETE CASCADE, event_id uuid, PRIMARY KEY(run_id,event_id)
);
CREATE TABLE IF NOT EXISTS order_events (
  run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  event_id uuid NOT NULL, order_id uuid NOT NULL, shop text NOT NULL,
  type text NOT NULL, version integer NOT NULL, occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp(), total_cents bigint NOT NULL,
  status text NOT NULL, kafka_partition integer NOT NULL, kafka_offset bigint NOT NULL
);
SELECT create_hypertable('order_events',by_range('occurred_at',INTERVAL '1 day'),if_not_exists=>true);
CREATE INDEX IF NOT EXISTS raw_by_run ON order_events(run_id,order_id,version);
CREATE TABLE IF NOT EXISTS order_state (
  run_id uuid REFERENCES runs ON DELETE CASCADE, order_id uuid, shop text NOT NULL,
  bucket_hour timestamptz NOT NULL, version integer NOT NULL, total_cents bigint NOT NULL,
  cancelled boolean NOT NULL, PRIMARY KEY(run_id,order_id)
);
CREATE TABLE IF NOT EXISTS shop_hourly (
  run_id uuid REFERENCES runs ON DELETE CASCADE, shop text, bucket_hour timestamptz,
  order_count integer NOT NULL, gross_cents bigint NOT NULL, revision integer NOT NULL,
  finalized boolean NOT NULL DEFAULT false, restatement boolean NOT NULL DEFAULT false,
  exported_revision integer NOT NULL DEFAULT 0, PRIMARY KEY(run_id,shop,bucket_hour)
);
CREATE TABLE IF NOT EXISTS consumer_offsets (
  run_id uuid REFERENCES runs ON DELETE CASCADE, partition integer,
  next_offset bigint NOT NULL, PRIMARY KEY(run_id,partition)
);
CREATE TABLE IF NOT EXISTS late_events (
  run_id uuid REFERENCES runs ON DELETE CASCADE, event_id uuid, shop text NOT NULL,
  bucket_hour timestamptz NOT NULL, revision integer NOT NULL, PRIMARY KEY(run_id,event_id)
);
CREATE TABLE IF NOT EXISTS pending_events (
  run_id uuid REFERENCES runs ON DELETE CASCADE, order_id uuid, version integer,
  event jsonb NOT NULL, added_at timestamptz NOT NULL DEFAULT now(), partition integer NOT NULL,
  kafka_offset bigint NOT NULL, PRIMARY KEY(run_id,order_id,version)
);
-- Retain missing delivery boundaries, never the skipped values.
CREATE TABLE IF NOT EXISTS gaps (
  run_id uuid REFERENCES runs ON DELETE CASCADE, partition integer, first_offset bigint,
  from_ts timestamptz NOT NULL, to_ts timestamptz NOT NULL, order_id uuid NOT NULL,
  shop text NOT NULL, bucket_hour timestamptz NOT NULL, detected_at timestamptz NOT NULL DEFAULT now(),
  missing_version integer,
  unrecoverable boolean NOT NULL DEFAULT false, PRIMARY KEY(run_id,partition,first_offset,order_id)
);
CREATE TABLE IF NOT EXISTS batches (
  batch_id uuid PRIMARY KEY, run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(), rows jsonb NOT NULL, checkpoint_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS one_export_per_run ON batches(run_id) WHERE checkpoint_at IS NULL;
CREATE TABLE IF NOT EXISTS warehouse.loads (
  batch_id uuid PRIMARY KEY REFERENCES batches ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS warehouse.shop_hourly_v (
  batch_id uuid NOT NULL REFERENCES warehouse.loads ON DELETE CASCADE, run_id uuid NOT NULL,
  shop text NOT NULL, bucket_hour timestamptz NOT NULL, revision integer NOT NULL,
  order_count integer NOT NULL, gross_cents bigint NOT NULL
);
CREATE OR REPLACE VIEW warehouse.shop_hourly_latest AS
  SELECT DISTINCT ON (run_id,shop,bucket_hour) * FROM warehouse.shop_hourly_v
  ORDER BY run_id,shop,bucket_hour,revision DESC;
CREATE TABLE IF NOT EXISTS faults (
  run_id uuid REFERENCES runs ON DELETE CASCADE, name text, remaining integer NOT NULL, PRIMARY KEY(run_id,name)
);
CREATE TABLE IF NOT EXISTS run_metrics (
  run_id uuid PRIMARY KEY REFERENCES runs ON DELETE CASCADE,
  event_ingested int DEFAULT 0, duplicate_skipped int DEFAULT 0, stale_skipped int DEFAULT 0,
  event_pending int DEFAULT 0, pending_released int DEFAULT 0, aggregate_updated int DEFAULT 0,
  bucket_finalized int DEFAULT 0, late_applied int DEFAULT 0, batch_exported int DEFAULT 0,
  batch_replayed int DEFAULT 0, gap_detected int DEFAULT 0, backfill_started int DEFAULT 0,
  backfill_completed int DEFAULT 0, gap_unrecoverable int DEFAULT 0, offset_committed int DEFAULT 0
);
