# Recorded PostgreSQL concurrency scenarios

These files come from the PR job's `trace-fixtures-postgres-concurrency` artifact, not a local run. Each JSON names its recording commit (`gitSha`), `ciRunUrl`, first `test` and all contributing `tests` with exact Jest names and source paths. Commit the downloaded bytes after the recorder commit without any TypeScript change in between.

| Fixture | Test | Evidence |
|---|---|---|
| `pg-lost-update.json` | T1 + T2 (atomic and row lock) | Concurrent stale reads, a lost increment, atomic addition and serialized reads under a row lock. Independent attempts reset the account. |
| `pg-write-skew.json` | T3 | The two doctors' actual counts, remaining staff and SQLSTATE after each isolation level. |
| `pg-skip-locked.json` | T4 | A held job, successful claims, work completed while the job is unavailable, then final receipts. Claims do not mean commits. |
| `pg-deadlock.json` | T5 | First locks, an observed wait, the deadlock result and a separate fixed-order run. |

`event` records what the test observed. An independent connection samples `pg_locks` joined with `pg_stat_activity`, then reads at most 20 rows per relevant table. For the wait event the lock sample itself triggers the event. The observer polls during the existing T5 race; it neither causes the conflict nor synthesizes a wait when it misses one. For a non-granted lock, `pid` identifies the waiting backend and `blockedBy` lists blocker PIDs. `xid` can be null before allocation; `transactionid` is the lock target, not necessarily the holder's own transaction. Relation locks alone do not identify a locked row.

Snapshots are not atomic: later commits may already be visible, uncommitted work is not, and samples can overlap. Interpret the event and test assertions first. Empty lock samples do not prove that no wait ever occurred.

From this lab with Docker and dependencies installed, use `TRACE_EXPORT_DIR=$(mktemp -d) npm run trace:export` for independent local observations. IDs and timestamps will differ; outside CI the run URL is null. Normal tests have no observer without this variable.
