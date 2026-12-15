# ADR 0001: Compare actual configuration in isolated containers

**Status:** Accepted for Lab 17

**Sources read:** 2026-12-16 (UTC+07)

## Decision

Use official Redis 7, PostgreSQL 16, Nginx 1.27, and Node 24 container images, with no third-party services. Use files or session SQL for policy settings, relative assertions for timing and memory, and a before profile that checks the actual failure cause. A relative Redis cap follows the measured baseline so idle overhead cannot make the fixed-size payload exercise meaningless across runners. A transient origin exit is injected by terminating a synthetic child process after recording a local fake operation, before any response headers. Testcontainers tears down isolated fixtures automatically. The configuration is for repeatable experiments, not deployment.

| Claim | Primary source |
| --- | --- |
| Redis OOM decisions depend on maxmemory policy; `volatile-lru` only considers keys with expiration and LRU is approximate. | [Redis key eviction](https://redis.io/docs/latest/develop/reference/eviction/), [Redis 7.4 redis.conf](https://github.com/redis/redis/blob/7.4/redis.conf) |
| RDB and AOF have different durability properties; `everysec` can lose about a second after a crash. | [Redis persistence](https://redis.io/docs/latest/operate/oss_and_stack/management/persistence/) |
| Statement and idle-in-transaction timeouts apply to different states; `57014` and `25P03` are their observed SQLSTATEs. | [PostgreSQL 16 client defaults](https://www.postgresql.org/docs/16/runtime-config-client.html), [SQLSTATE appendix](https://www.postgresql.org/docs/16/errcodes-appendix.html) |
| `work_mem` applies per operation; concurrent sessions can consume a multiple of the setting. | [PostgreSQL 16 resource consumption](https://www.postgresql.org/docs/16/runtime-config-resource.html) |
| Standard vacuum reuses space and ordinarily does not return it to the OS, but can truncate free tail pages; `n_dead_tup` is an estimate. | [PostgreSQL 16 routine vacuuming](https://www.postgresql.org/docs/16/routine-vacuuming.html), [statistics views](https://www.postgresql.org/docs/16/monitoring-stats.html) |
| Proxy read timeout is between reads. Retry after sending a non-idempotent request requires explicit opt-in, and only while nothing has been sent to the client. | [Nginx read timeout](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_read_timeout), [upstream retry](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_next_upstream) |
| Request size limit returns 413; a backup origin is used when primary origins are unavailable. | [Nginx body limit](https://nginx.org/en/docs/http/ngx_http_core_module.html#client_max_body_size), [upstream server parameters](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#server) |
| HTTPS listeners require explicit TLS settings and certificates; not part of this lab. | [Nginx configuring HTTPS servers](https://nginx.org/en/docs/http/configuring_https_servers.html) |

## Consequences

Actual infrastructure behavior is covered without hard-coding CPU timings or memory footprints. No comparison is a production benchmark. Redis uses a graceful Docker restart and waits for AOF sync; PostgreSQL tests manual vacuum for observable maintenance and do not test autovacuum scheduling; the proxy test deliberately uses fixed primary/backup origins instead of benchmarking a balancing policy.
