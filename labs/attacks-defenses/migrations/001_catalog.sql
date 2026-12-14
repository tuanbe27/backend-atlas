CREATE TABLE products (
  id integer PRIMARY KEY,
  name text NOT NULL,
  category text NOT NULL,
  internal_cost integer NOT NULL CHECK (internal_cost >= 0)
);
