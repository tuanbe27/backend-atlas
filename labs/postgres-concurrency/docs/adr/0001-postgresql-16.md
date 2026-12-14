# ADR 0001: Real PostgreSQL 16 sessions, no simulated isolation

**Accepted · 2026-12-15 (Vietnam)**

Use a NestJS application context, node-postgres and raw SQL in an isolated
PostgreSQL 16 container. Session-level transaction state and lock queues are
the subject of the experiment; a mock or SQLite would change that behavior.
A standalone application context avoids introducing a public failure-trigger
endpoint. The Compose service exists for manual inspection, not as a second
database required by the tests.

Inspect SQLSTATE rather than localized server messages. These names and
values come from [PostgreSQL 16 Appendix A](https://www.postgresql.org/docs/16/errcodes-appendix.html)
(read 2026-12-15):

| SQLSTATE | PostgreSQL condition | Treatment in this lab |
|---|---|---|
| 40001 | serialization_failure | Retry the whole T2 transaction, count the T3 abort. |
| 40P01 | deadlock_detected | Observe one victim, then order the locks in T5. |
| 23505 | unique_violation | Classify duplicate deliveries on the single inbox key in T6. |
| 55P03 | lock_not_available | Bound lock waits in T4 and T9. |
| 57014 | query_canceled | Observe statement cancellation in T8, separately from a pool timeout. |

## Sources and trade-offs

All links below were read on 2026-12-15 (Vietnam).

- [Transaction isolation](https://www.postgresql.org/docs/16/transaction-iso.html):
  READ COMMITTED is the default. REPEATABLE READ is snapshot isolation,
  whereas SERIALIZABLE can reject otherwise successful transactions.
- [Explicit locking](https://www.postgresql.org/docs/16/explicit-locking.html)
  and [CREATE INDEX](https://www.postgresql.org/docs/16/sql-createindex.html):
  ordinary index builds conflict with writers; concurrent builds do more
  work and may wait for old transactions without excluding new writes.
- [Multicolumn indexes](https://www.postgresql.org/docs/16/indexes-multicolumn.html),
  [partial indexes](https://www.postgresql.org/docs/16/indexes-partial.html)
  and [Using EXPLAIN](https://www.postgresql.org/docs/16/using-explain.html):
  column order, predicates and statistics matter. Validate plan structure,
  not absolute timings from a shared runner.
- [node-postgres Pool](https://node-postgres.com/apis/pool):
  a checked-out client belongs to its caller until release. Pool acquisition
  and server query cancellation are separate failure domains.
