-- 001_init.sql — initial schema for the Shopify Webhook Pipeline lab.

CREATE TABLE IF NOT EXISTS runs (
  run_id      uuid PRIMARY KEY,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS webhook_inbox (
  id              bigserial PRIMARY KEY,
  run_id          uuid NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  webhook_id      text NOT NULL,
  topic           text NOT NULL,
  shop_domain     text NOT NULL,
  triggered_at    timestamptz,
  fail_mode       text,
  raw_payload     text NOT NULL,
  enqueue_status  text NOT NULL DEFAULT 'pending',
  process_status  text NOT NULL DEFAULT 'pending',
  attempts        integer NOT NULL DEFAULT 0,
  last_error      text,
  received_at     timestamptz NOT NULL DEFAULT now(),
  processed_at    timestamptz,
  CONSTRAINT webhook_inbox_run_webhook_key UNIQUE (run_id, webhook_id)
);

CREATE INDEX IF NOT EXISTS idx_webhook_inbox_pending_enqueue
  ON webhook_inbox (enqueue_status, received_at)
  WHERE enqueue_status = 'pending';

CREATE TABLE IF NOT EXISTS customer_support_orders (
  run_id             uuid NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  order_id           text NOT NULL,
  shop_domain        text NOT NULL,
  customer_email     text,
  financial_status   text,
  fulfillment_status text,
  total_price        text,
  shipping_city      text,
  support_note       text,
  projected_hash     text NOT NULL,
  source_updated_at  timestamptz NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, order_id)
);

CREATE TABLE IF NOT EXISTS support_effects (
  id             bigserial PRIMARY KEY,
  run_id         uuid NOT NULL REFERENCES runs(run_id) ON DELETE CASCADE,
  order_id       text NOT NULL,
  webhook_id     text NOT NULL,
  projected_hash text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_effects_run_webhook_key UNIQUE (run_id, webhook_id)
);

CREATE TABLE IF NOT EXISTS run_metrics (
  run_id              uuid PRIMARY KEY REFERENCES runs(run_id) ON DELETE CASCADE,
  received            integer NOT NULL DEFAULT 0,
  rejected_hmac       integer NOT NULL DEFAULT 0,
  duplicate_delivery  integer NOT NULL DEFAULT 0,
  skipped_stale       integer NOT NULL DEFAULT 0,
  skipped_no_change   integer NOT NULL DEFAULT 0,
  ignored_topic       integer NOT NULL DEFAULT 0,
  processed           integer NOT NULL DEFAULT 0,
  retried             integer NOT NULL DEFAULT 0,
  dlq                 integer NOT NULL DEFAULT 0,
  replayed_from_inbox integer NOT NULL DEFAULT 0
);
