# Lab 14 · MongoDB Change Streams

A consumer that saves a resume token too soon can lose a sale. One that
saves it too late can count the same sale twice. This lab kills a real
consumer between writes and inspects the PostgreSQL projection after restart.

## What this proves

The [integration suite](test/change-streams.integration.test.ts) drives a
single-node MongoDB 7 replica set and PostgreSQL 16. A NestJS 11 application
context owns the [projection and checkpoints](src/projection.ts). No HTTP
service or external account is needed.

| Case | Experiment and observation |
|---|---|
| S1 | Open a collection stream before writing. Insert, update, delete arrive in order. The update has a delta and no default full document. |
| S2 | Enable pre/post-images and finish two updates before reading. The first delta says 1; a later lookup sees 2. Required images for the same event show 0 → 1. |
| S3 | A [consumer](test/consumer.ts) receives SIGKILL after the token write. A separately committed token skips the sale (0). With one transaction, the uncommitted token disappears and restart projects 7. |
| S4 | Kill after the effect, before checkpoint. Both consumers see the sale twice. Blind addition produces 14; committing the token receipt with the effect keeps 7. |
| S5 | Insert between reading a snapshot and subscribing. The late subscriber misses that row. Replay from the earlier operation time, merging overlap by id and increasing version. |
| S6 | Match inserts and retain their event IDs. Removing or rewriting the ID raises 280 **on delivery** of a resumed event, not when saving a new checkpoint. |
| S7 | Drop a collection. Observe drop, invalidate and cursor closure. After recreation, the invalidation token fails with resumeAfter (260) but works with startAfter. |
| S8 | [Roll the actual oplog](test/rollover.ts) beyond a saved event, observe error 286, mark history incomplete, then [rebuild](src/resync.ts) and verify the next live event. |

## Run

Use Node 24, npm 11 and a local Docker daemon on Linux. In this directory:

```sh
npm ci
npx tsc --noEmit
npm run build
npm test
TRACE_EXPORT_DIR="$(mktemp -d)" npm run trace:export
```

Build first: S3/S4 launch the compiled consumer as separate processes.
Each suite creates new containers, applies the [migration](migrations/001_projection.sql)
and stops the containers. No user-provided database URL is read. MongoDB is
bound to loopback on a dynamically assigned host port. The tests use fixed
event order and explicit end markers; S8 polls the oldest retained timestamp
rather than assuming truncation after a fixed delay.

The [workflow](../../.github/workflows/lab-change-streams.yml) runs the suite
normally, exports the five JSON traces and checks their provenance. On a PR,
a separate job runs all eight tests ten consecutive times without retries.
In artifact `trace-fixtures-change-streams`, inspect `cs-atomic` (S3),
`cs-idempotent` (S4), `cs-snapshot` (S5), `cs-invalidate` (S7) and
`cs-history-lost` (S8). Each JSON file has a run ID, commit, CI URL,
source test, server versions and ordered observations. The checkpoints in
these files refer only to disposable local fixtures. No web replay here.

## Known limitations

One replica-set member, no sharding, no failover and no throughput measurements.
The lab does not prove exactly-once delivery to external services. The insert-only
rebuild uses a bounded snapshot and a writer-controlled final insert; a live
mutable catalog also needs versioned updates, delete handling and a cutover
strategy. A resync restores current state, not every intermediate event.

S8 configures a small fresh oplog at startup; this is **not** a simulated
driver error or an online resize. Do not apply these test settings to a real
deployment. See the [decision record](docs/adr/0001-change-streams.md).
