CREATE TABLE IF NOT EXISTS orders (
  run_id uuid NOT NULL,
  order_id uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (run_id, order_id)
);
CREATE INDEX IF NOT EXISTS orders_expiry ON orders (expires_at);
