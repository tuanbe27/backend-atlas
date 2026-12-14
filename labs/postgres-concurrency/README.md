# Lab 10 · PostgreSQL Concurrency

Two database sessions can each execute valid SQL and still lose a deposit.
This lab forces the conflicting reads to occur before either write. It then
compares the broken result with three ways to preserve the balance.

## What this proves

The [nine integration tests](src/postgres.integration.test.ts) exercise a real
PostgreSQL 16 instance. A NestJS [database provider](src/database.ts) owns the
pool and transaction boundaries. There is no public HTTP API. The test-only
[offline recordings](trace-fixtures/README.md) cover T1–T5.

| Test | Counterexample | Protected path |
|---|---|---|
| T1 | Two sessions read 100, then each writes 110. | In-place addition preserves both increments. |
| T2 | All three callers use stale values. | Compare an atomic update, a row lock and a full serializable retry. |
| T3 | Two doctors each observe two on call and both leave. | Serializable isolation aborts one transaction. |
| T4 | Four consumers queue behind one held job. | Skip the held row, commit receipts for the others, then collect the first. |
| T5 | Two clients acquire the same locks in reverse order. | Order both sets of IDs consistently. |
| T6 | Without a unique key, eight deliveries all insert. | Compare conflict suppression and handling a unique violation. |
| T7 | A selective lookup has no matching index. | Compare real plan nodes and index names for five query/index combinations. |
| T8 | The only pool client stays checked out. | Bound the SQL statement and release the client even on error. |
| T9 | A queued index build blocks a later insert. | Build concurrently and check both the committed rows and index validity. |

## Run

Node 24, npm 11 and a working Docker daemon are required. From this directory:

```sh
npm ci
npx tsc --noEmit
npm run build
npm run test:red
npm test
```

The red checker intentionally runs failing Jest cases and succeeds **only** if
all nine have the expected failing assertion and matching database evidence.
The default run executes the corrected profile. Run a single case with
`npm test -- -t '^T4:'`. Each Jest invocation boots its own Testcontainers
database, applies [001_init.sql](migrations/001_init.sql) and disposes of it.
It never uses an operator-supplied database URL.

The [workflow](../../.github/workflows/lab-postgres-concurrency.yml) records
`results/` JSON under `postgres-concurrency-evidence` (before and default)
and `postgres-concurrency-ten` (ten fresh runs, fail-fast, no test retries).
In particular, inspect `default/T7.json` and the five unmodified PostgreSQL
plan arrays in `default/T7-*.json`. The outer plan may be a gather or a bitmap
heap scan. Inspect nested nodes rather than inferring an index from elapsed time.

For interactive SQL, [Compose](compose.yaml) provides only PostgreSQL, with no
published port. The schema initializes once on a new volume. Use a throwaway
local password and discard the isolated lab data when done:

```sh
export POSTGRES_PASSWORD="$(openssl rand -hex 20)"
docker compose up -d --wait
docker compose exec postgres psql -U atlas -d atlas_lab10
# After closing psql:
docker compose down -v
unset POSTGRES_PASSWORD
```

## Known limitations

One node, no replicas, synthetic data and controlled interleavings: this is
neither a latency benchmark nor production evidence. Processing a job once
inside this database says nothing about exactly-once remote calls. The lease
and retry behavior of external systems is not modeled. There is intentionally
no web replay here.

See [the interleavings and timeouts](docs/failure-scenarios.md) and the
[decision record and sources](docs/adr/0001-postgresql-16.md).
