CREATE TABLE IF NOT EXISTS runs (
  run_id uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  ready boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX IF NOT EXISTS rabbit_run_prefix_idx ON runs (left(run_id::text, 8));

CREATE TABLE IF NOT EXISTS processed_messages (
  run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  queue_name text NOT NULL,
  message_id uuid NOT NULL,
  PRIMARY KEY (run_id, queue_name, message_id)
);

CREATE TABLE IF NOT EXISTS notifications_sent (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  queue_name text NOT NULL,
  message_id uuid NOT NULL,
  routing_key text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS notification_run_idx ON notifications_sent (run_id, id);

CREATE TABLE IF NOT EXISTS rabbit_metrics (
  run_id uuid PRIMARY KEY REFERENCES runs ON DELETE CASCADE,
  published integer NOT NULL DEFAULT 0,
  confirmed integer NOT NULL DEFAULT 0,
  unroutable integer NOT NULL DEFAULT 0,
  delivered integer NOT NULL DEFAULT 0,
  acked integer NOT NULL DEFAULT 0,
  nacked integer NOT NULL DEFAULT 0,
  duplicate_skipped integer NOT NULL DEFAULT 0,
  retry_scheduled integer NOT NULL DEFAULT 0,
  dead_lettered integer NOT NULL DEFAULT 0,
  parked integer NOT NULL DEFAULT 0,
  consumer_cancelled integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS rabbit_faults (
  run_id uuid NOT NULL REFERENCES runs ON DELETE CASCADE,
  name text NOT NULL,
  target text NOT NULL DEFAULT '',
  remaining integer NOT NULL,
  PRIMARY KEY (run_id, name, target)
);
