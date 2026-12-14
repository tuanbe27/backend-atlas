CREATE TABLE IF NOT EXISTS runs (
  run_id uuid PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  events int NOT NULL DEFAULT 0,
  fault text
);
CREATE TABLE IF NOT EXISTS run_metrics (
  run_id uuid REFERENCES runs ON DELETE CASCADE,
  name text NOT NULL,
  value int NOT NULL,
  PRIMARY KEY (run_id, name)
);
CREATE TABLE IF NOT EXISTS dlt_records (
  run_id uuid REFERENCES runs ON DELETE CASCADE,
  event_id uuid NOT NULL,
  source_partition int NOT NULL,
  source_offset bigint NOT NULL,
  attempts int NOT NULL,
  reason text NOT NULL,
  PRIMARY KEY (run_id, event_id)
);
