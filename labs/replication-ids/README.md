# Lab 15 · Replication, Sharding & IDs

Run with Node 24 and local Docker: `npm ci && npm run build && npm run test:red && npm test`.
The wrapper requires all eight unchanged assertions to fail for the right observations first.
A transport, permission or container startup failure fails the wrapper too. The second run
uses fresh PostgreSQL 16 containers. CI repeats the normal suite ten times.

## What this proves

| Case | Counterexample → check |
|---|---|
| D1 | Pause WAL replay (not delivery); a committed key is missing on the standby. Serve the critical read on the primary; confirm visibility after resume. |
| D2 | An immediate replica read misses a write. Poll replay LSN against a post-commit fence, count one timeout fallback and serve the next read on the caught-up standby. |
| D3 | A local commit can return while the standby is paused. Observe the primary waiting on SyncRep before resuming replay; compare logged COMMIT durations, not a machine-specific threshold. |
| D4 | Routing the write to the standby returns 25006; the writer pool succeeds. |
| D5 | Contrast paused replay with an idle primary. An old last replay timestamp is not necessarily a positive byte gap. A negative sampled delta means the replica has passed the sampled fence. |
| D6 | Count a 4,096-row tail by tableoid. Compare a single hot ID range to four PostgreSQL hash partitions for 512 synthetic shop IDs. |
| D7 | Compare 200,000 entries per UUID key in creation order. Report bytes and pages for the primary-key B-trees. Verify the candidate actually contains v7, then compare sizes. |
| D8 | Give two generators distinct machine bits. Test rollover after 4,096 IDs in one millisecond, reject rollback and round-trip the ID as a decimal string. |

See the [integration suite](test/replication.integration.test.ts), [read router](src/router.ts),
[ID source](src/ids.ts) and [design decision](docs/adr/0001-replication.md).

## Known limitations

One streaming standby, no promotion or failover. A replica does not increase write capacity.
The poll budget covers replay progress, not arbitrary network stalls: driver timeouts apply separately.
Single-server table partitioning illustrates distribution, not multi-machine sharding.
UUIDv7 exposes time; the monotonic fixture deliberately assigns a distinct millisecond per row.
Index packing depends on insertion order, random keys and storage settings. No throughput claims.
The ID source uses a synthetic epoch, 41 time bits, 10 machine bits and 12 counter bits;
machine assignment, persistent state across restarts and production clock recovery are out of scope.
