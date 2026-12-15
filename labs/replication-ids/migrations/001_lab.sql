CREATE TABLE entries (id text PRIMARY KEY);
CREATE TABLE by_id (id int, shop_id int) PARTITION BY RANGE (id);
CREATE TABLE by_shop (id int, shop_id int) PARTITION BY HASH (shop_id);

DO $$
BEGIN
  FOR i IN 0..3 LOOP
    EXECUTE format('CREATE TABLE range_%s PARTITION OF by_id FOR VALUES FROM (%s) TO (%s)',
                   i, i * 10000, (i + 1) * 10000);
    EXECUTE format('CREATE TABLE hash_%s PARTITION OF by_shop FOR VALUES WITH (modulus 4, remainder %s)', i, i);
  END LOOP;
END $$;

CREATE TABLE uuid_v4 (id uuid PRIMARY KEY);
CREATE TABLE uuid_v7 (id uuid PRIMARY KEY);

-- Illustrative RFC 9562 layout. One synthetic millisecond per row, NOT a wall-clock benchmark.
CREATE FUNCTION lab_uuid7(ms bigint) RETURNS uuid LANGUAGE SQL VOLATILE AS $$
  WITH bits AS MATERIALIZED (SELECT replace(gen_random_uuid()::text, '-', '') AS u)
  SELECT (lpad(to_hex(ms), 12, '0') || '7' || substr(u, 14))::uuid FROM bits
$$;
