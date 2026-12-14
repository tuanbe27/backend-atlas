-- This migration runs once, on an empty, disposable PostgreSQL 16 database.
CREATE ROLE atlas_runtime LOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT NOCREATEDB NOCREATEROLE;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;

CREATE TABLE orders (
  shop_id text NOT NULL CHECK (shop_id <> ''),
  id text NOT NULL,
  description text NOT NULL,
  refunded boolean NOT NULL DEFAULT false,
  PRIMARY KEY (shop_id, id)
);
CREATE TABLE profiles (
  shop_id text NOT NULL CHECK (shop_id <> ''),
  subject text NOT NULL,
  display_name text NOT NULL,
  PRIMARY KEY (shop_id, subject)
);
CREATE TABLE receipts (
  shop_id text NOT NULL CHECK (shop_id <> ''),
  event_id text NOT NULL,
  PRIMARY KEY (shop_id, event_id)
);

-- Scope both existing rows and new row versions. Missing context matches none.
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_orders ON orders TO atlas_runtime
  USING (shop_id = current_setting('app.shop_id', true))
  WITH CHECK (shop_id = current_setting('app.shop_id', true));
ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE profiles FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_profiles ON profiles TO atlas_runtime
  USING (shop_id = current_setting('app.shop_id', true))
  WITH CHECK (shop_id = current_setting('app.shop_id', true));
ALTER TABLE receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE receipts FORCE ROW LEVEL SECURITY;
CREATE POLICY shop_receipts ON receipts TO atlas_runtime
  USING (shop_id = current_setting('app.shop_id', true))
  WITH CHECK (shop_id = current_setting('app.shop_id', true));

GRANT SELECT, UPDATE (refunded) ON orders TO atlas_runtime;
GRANT SELECT, UPDATE (display_name) ON profiles TO atlas_runtime;
GRANT INSERT ON receipts TO atlas_runtime;
