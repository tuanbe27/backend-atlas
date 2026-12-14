# Interleavings and checks

All cases share one fresh database per Jest invocation but isolate their own
tables or reset their state. Each transaction owns its client until commit or
rollback. A barrier waits for participants, not for an assumed CPU speed.

## T1–T3: snapshots and retries

- Under READ COMMITTED both clients read 100 and wait at the same barrier.
  Computing 110 outside the update loses one deposit even though the updates
  themselves take row locks. T1 repeats the operation with an atomic increment.
- T2 places its rendezvous **before** a locking read. Waiting after locking the
  row would prevent the second reader from reaching the rendezvous. With
  SERIALIZABLE the barrier instead follows both first reads; a 40001 retries
  the entire transaction, including the read, without revisiting the barrier.
  This is a bounded demonstration, not a universal retry policy.
- PostgreSQL REPEATABLE READ uses snapshot isolation. In T3 the transactions
  write different rows, so preventing a lost update alone does not preserve
  the cross-row invariant. At SERIALIZABLE one of the two transactions fails;
  this test reports the failure instead of automatically resubmitting the request.

## T4–T6: locks and uniqueness

- T4 keeps job 1 locked until four consumers have attempted to finish the
  backlog. Their first successful claims must overlap. Each receipt and job
  completion share one transaction. While the holder is still active, the
  protected path must have drained exactly the other eleven jobs. A two-second
  lock timeout bounds the deliberately unprotected version. It is not a
  throughput assertion. SKIP LOCKED does not guarantee fairness or avoid
  unrelated table-level locks.
- T5 captures the database's current deadlock_timeout, not a hard-coded
  estimate of how long detection should take. The opposing orders synchronize
  after the first lock. Ordered writers meet before acquisition, then one can
  finish before the other proceeds. The identity of a deadlock victim is immaterial.
- T6 uses two waves of eight concurrent inserts, resetting the inbox in
  between. Without uniqueness there is no conflict for either strategy to
  observe. With it, one statement inserts and seven are ignored or rejected.
  Catching 23505 here works on independent autocommit statements; in an open
  transaction a failing statement requires rollback or savepoint recovery.

## T7: plans, not a stopwatch

The synthetic 200,000-row table has 1,000 tenants and an integer time key.
After ANALYZE a single tenant and half the time range select 100 rows.
Reversing the index columns can still produce an index scan; the leading
range limits how much a later equality can narrow the scanned part of a
PostgreSQL 16 B-tree. Compare buffers and plan trees rather than assuming
the reversed index is never used. The pending-only query returns 20 rows.
Compare its regular and partial index plans with the same predicate. Only
one candidate index is present for each sample, and no planner method is
disabled. Exact costs and scan choices can differ with data and statistics.

## T8–T9: distinct deadlines

- T8 holds a preconnected slot until the next checkout actually times out
  (800 ms). A separate statement with a 200 ms server deadline attempts
  a five-second sleep. Its cancellation does not release a pool client by
  itself. The next request succeeds only when the handler returns the client.
- T9 holds a write transaction open while a different session issues CREATE
  INDEX. Polling pg_locks observes the pending ShareLock or the granted
  ShareUpdateExclusiveLock **before** sending a third session's insert. A
  normal build is queued behind the original writer; the later writer waits
  behind that request and hits its 800 ms lock timeout. CONCURRENTLY lets the
  new insert commit before the old writer finishes. Both builds must finally
  produce a valid index. The migration session sets lock_timeout to five
  seconds; the observation watchdog is four seconds, and each ordinary
  statement is bounded at fifteen seconds. These are safety stops, not
  measured latency targets. Concurrent creation cannot run in an explicit
  transaction and may leave an invalid index after failure.
