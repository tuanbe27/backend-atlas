# Lab 17: Ops Configurations

Run eight reliability comparisons against disposable Redis 7, PostgreSQL 16, and Nginx 1.27 containers using Node.js 24 and Docker. The synthetic origin runs as local child processes in a fourth container. Test clients use mapped loopback endpoints; origins talk only over a disposable Docker bridge. No live shop, shared database, or external service is needed.

```sh
npm ci
npm run build
npm run test:red
npm test
```

`test:red` runs the same Jest assertions with the test-only before profile and succeeds **only** after all eight tests fail for their intended observed reason. View the `OBSERVED` lines for counts and error codes. The ordinary test runs both sides of each comparison without the before profile. For fresh repeats the workflow invokes the supported test entry point ten times.

## What this proves

| Case | Observation | Configuration |
| --- | --- | --- |
| O1 | A real Redis write fails with OOM while an earlier key remains readable. The caller surfaces the capacity error instead of reporting a cache miss. | [noeviction.conf](redis/noeviction.conf) |
| O2 | No-TTL keys under `volatile-lru` cannot be evicted. Under `allkeys-lru` the lab acknowledges more inserts than it has keys left, and the final key is readable. It does not assert an exact victim from approximate LRU. | [volatile-lru.conf](redis/volatile-lru.conf), [allkeys-lru.conf](redis/allkeys-lru.conf) |
| O3 | The same restart loses an in-memory key without persistence and restores a key whose AOF fsync was confirmed. `everysec` can lose about one second of writes after a crash; this restart is not a crash-loss benchmark. | [volatile-only.conf](redis/volatile-only.conf), [persistent.conf](redis/persistent.conf) |
| O4 | Statement timeout cancels a running statement with `57014`. The idle transaction timeout closes an idle transaction with `25P03`; another session can obtain its lock. A session limit is not a substitute for query or index design. | [timeouts.sql](sql/timeouts.sql) |
| O5 | The identical unindexed sort of 200,000 rows spills to disk at the lower `work_mem` and uses an in-memory quicksort at the higher setting. This budget is per execution operation, not a server-wide allowance; concurrency and sessions multiply it. | [work-mem.sql](sql/work-mem.sql) |
| O6 | An update with table autovacuum disabled adds dead tuples and grows the relation. Plain `VACUUM` frees reusable pages and reduces dead tuples without reducing file size in this layout, where the live rows occupy the new tail pages. | [vacuum.sql](sql/vacuum.sql) |
| O7 | An SSE stream with a silent interval is interrupted by the tighter proxy read timeout, unlike the same origin with a longer interval. A body exceeding the configured limit returns 413 with no origin arrival. Compare the heartbeat mechanism in [Lab 16](../realtime-delivery/README.md). | [streams.conf](nginx/streams.conf) |
| O8 | A primary process exits before replying. Default retry forwards a GET; permissive retry sends the already-forwarded POST to the backup and records two synthetic effects. The default POST policy avoids the second effect but cannot turn the missing response into success. For ambiguous outcomes use a real idempotency contract as in [Lab 2](../webhook/README.md). | [upstream-retry.conf](nginx/upstream-retry.conf) |

## Known limitations

- Single Redis and PostgreSQL node, one private bridge; no cluster recovery or multi-node durability claim.
- No real TLS, proxy across the internet, production ingress, or real orders. See [Nginx TLS setup](https://nginx.org/en/docs/http/configuring_https_servers.html) before deploying a service.
- No throughput, durability-window measurement, or recommended production sizing. Timeouts and memory caps make the comparison observable; they are not tuning guidance.
- Nginx retries happen before it has sent anything to the client. The fault fixture commits a fake effect then the original process exits before sending headers; it does not demonstrate retries after a partial response.

See [ADR 0001](docs/adr/0001-real-configs.md) for source material and controls.
