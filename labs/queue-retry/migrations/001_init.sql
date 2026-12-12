-- 001_init.sql — initial schema for the Queue & Retry lab.

CREATE TABLE IF NOT EXISTS runs (
  id          uuid PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS orders (
  run_id      uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  order_id    text NOT NULL,
  status      text NOT NULL DEFAULT 'queued',
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, order_id)
);

CREATE TABLE IF NOT EXISTS order_effects (
  id          bigserial PRIMARY KEY,
  run_id      uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  order_id    text NOT NULL,
  job_id      text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_effects_run_order_key UNIQUE (run_id, order_id)
);
