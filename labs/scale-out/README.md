# Lab 18: Scaling Out

This lab runs separate NestJS 11 child processes or containers behind a small Node.js round-robin proxy, with real Redis 7 and PostgreSQL 16 from Testcontainers. Docker and Node.js 24 are required. Use only with the synthetic fixture; the origin does not start except inside the lab harness.

```sh
npm ci
npm run build
npm run test:red
npm test
```

The proxy and published fixture ports are bound to host loopback, with test containers on a disposable bridge. Container CPU, memory, PID and log limits are explicit. Before-mode is propagated only by the test runner, and the red wrapper requires actual Jest assertion failures attributable to the corresponding observed fault. The quota check stays defended in both profiles; its per-instance baseline is a named TODO rather than a claimed comparison.

## What this proves

| Case | Observations |
| --- | --- |
| S1 | Logging in on one process and then hitting another returns 401 with per-process sessions; sharing the session through Redis fixes the handoff. Sticky routing can keep requests on the same process but cannot recover that process's session after it exits. |
| S2 | One Redis quota admits exactly 10 legitimate requests and returns 429 to the remainder while requests are routed across three live origins. Counter increment and first expiry are atomic; after expiry a fresh window starts at one. The local-counter negative baseline is not implemented or counted as red. |
| S3 | The second process serves a cached old price after the first writes, until its TTL. With a shared cache, the write invalidates the reading process's cache as well. This example does not prove atomic invalidation with a DB commit, and Redis Pub/Sub can lose messages while a subscriber is offline. |
| S4 | Independent scheduled timers race on the same reporting period. A real Redis `SET NX PX` makes one the usual leader; after expiry another actually takes over while the first still runs, and the unique PostgreSQL slot prevents a duplicate. An expiring lock is not exactly-once delivery or a substitute for unique constraints or fencing. |
| S5 | One process stays alive when its dedicated PostgreSQL dependency is stopped. Routing on liveness sends requests that return 503; checking readiness removes that process, and the two healthy origins continue serving. |
| S6 | The fixture terminates each instance in sequence with an admitted request in flight. Immediate termination produces proxy errors; the drain path first withdraws readiness, continues taking traffic on other workers, then finishes the admitted request before exit. |
| S7 | A private directory on origin A cannot serve the fixture file on origin B. Shared storage uses a local directory common to the processes, not a cloud object service. |
| S8 | Identical CPU work is dispatched through one or three equally quota-limited Docker origins. The fixture asserts the throughput relationship, then measures the same CPU work plus a serial gate in shared PostgreSQL, counting distinct server connections and observing a smaller scaling gain. |

## Known limitations

- Single machine, simple round-robin with active readiness probes; no load-balancer discovery, cloud routing, TLS, autoscaling, failover, or production load test.
- The allowlist of synthetic paths is for this exercise, not an authentication or access-control implementation. In the before profile S2 keeps the counter in each process, so three origins grant 30 of 30 requests instead of 10.
- S4 schedules controlled real timers instead of installing a production cron service. Its lock can expire: use a fencing/unique invariant appropriate to the operation. A unique row in PostgreSQL does not make an external side effect exactly once.
- S6 releases the admitted request and acknowledges readiness withdrawal from the harness. It does not replicate a Kubernetes termination grace period; compare [Lab 9](../docker-deploy/README.md).
- S8 serializes a PostgreSQL operation deliberately; this is a synthetic shared limit, not a general performance claim. The file service is a local directory simulation, not S3 or MinIO; compare [Lab 16](../realtime-delivery/README.md).
- The lease, rate window and health deadlines are compressed to make the comparisons run quickly. Do not import them as production values. See the Redis mechanisms in [Lab 4](../redis-concurrency/README.md).

See [ADR 0001](docs/adr/0001-routing-and-shared-state.md).
