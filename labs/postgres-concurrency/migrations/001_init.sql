CREATE TABLE accounts (id integer PRIMARY KEY, balance integer NOT NULL);
INSERT INTO accounts VALUES (1, 100), (2, 100);

CREATE TABLE doctors (id integer PRIMARY KEY, on_call boolean NOT NULL);
INSERT INTO doctors VALUES (1, true), (2, true);

CREATE TABLE jobs (id integer PRIMARY KEY, done boolean NOT NULL DEFAULT false);
INSERT INTO jobs (id) SELECT generate_series(1, 12);
CREATE TABLE receipts (job_id integer NOT NULL REFERENCES jobs, worker integer NOT NULL);

CREATE TABLE inbox (event_id integer NOT NULL UNIQUE);
CREATE TABLE orders (id integer NOT NULL, tenant_id integer NOT NULL, created_at integer NOT NULL, pending boolean NOT NULL);
CREATE TABLE ledger (amount integer NOT NULL);
