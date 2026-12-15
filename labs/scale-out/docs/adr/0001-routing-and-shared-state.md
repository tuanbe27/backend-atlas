# ADR 0001 — Round-robin routing and shared state

**Status:** Accepted for the lab. Checked against the primary sources below on 2026-12-16 (UTC+07).

## Context and decision

Use a local Node HTTP proxy to route over actual NestJS instances. The round-robin order and probe outcome can be observed in the test; application state is not stored in the balancer. Redis 7 is shared for sessions, request accounting, cache state and lease acquisition. PostgreSQL 16 is the last line of defence against duplicate report writes. Files can be read across instances using a shared directory; that directory is a stand-in for object storage, not an implementation of it.

The lab needs an active readiness decision for the rolling-deploy test. NGINX Open Source is a useful round-robin example and can passively mark peers unavailable based on real upstream failures. Its built-in periodic active HTTP health checks require NGINX Plus. The Node proxy makes the health policy explicit for this lab without implying that NGINX Open Source actively probes the routes.

Before exit, the application marks itself unready, waits for that state to be observed by the balancer, and lets admitted requests finish. Liveness, readiness and startup probes are distinct concepts in Kubernetes; this test does not run Kubernetes or claim to reproduce its routing timing.

A lease with a TTL is a coordination hint, not proof a prior worker stopped. The database must still enforce one write per report period. Redis Pub/Sub may inform peers that cached data changed; it is at-most-once, so a missed notification needs a bounded freshness policy or an authoritative shared store.

## Official references and concrete decisions

| Claim or decision | Primary source | Read date |
| --- | --- | --- |
| Upstream groups use weighted round robin by default; passive failure limits and fail timeout are separate parameters. | [NGINX upstream module](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#upstream) | 2026-12-16 |
| Built-in active HTTP probes are a Plus feature; Open Source also has passive health checks. | [NGINX HTTP health checks](https://docs.f5.com/nginx/admin-guide/load-balancer/http-health-check/) | 2026-12-16 |
| Use Redis SET plus NX and PX for conditional acquisition with a millisecond expiry. | [Redis SET](https://redis.io/docs/latest/commands/set/) | 2026-12-16 |
| INCR is atomic; coupling a first increment to expiry can use one Lua execution. | [Redis INCR, rate limiter pattern](https://redis.io/docs/latest/commands/incr/#pattern-rate-limiter-2) | 2026-12-16 |
| Pub/Sub has at-most-once delivery, not durable replay. | [Redis Pub/Sub](https://redis.io/docs/latest/develop/pubsub/#delivery-semantics) | 2026-12-16 |
| A database unique constraint owns the final report invariant even if a lease expires. | [PostgreSQL 16: unique constraints](https://www.postgresql.org/docs/16/ddl-constraints.html#DDL-CONSTRAINTS-UNIQUE-CONSTRAINTS) | 2026-12-16 |
| NestJS lifecycle hooks define application shutdown stages; the application must decide when to leave rotation. | [NestJS lifecycle events](https://docs.nestjs.com/fundamentals/lifecycle-events#application-shutdown) | 2026-12-16 |
| Readiness failure removes a destination from service endpoints; liveness can trigger a restart. | [Kubernetes probes](https://kubernetes.io/docs/concepts/workloads/pods/probes/) | 2026-12-16 |
| Per-container CPU quotas cap CPU cycles; the test isolates a shared database bottleneck on one host. | [Docker resource constraints](https://docs.docker.com/engine/containers/resource_constraints/#cpu) | 2026-12-16 |

## Limits

One host, toy round-robin balancer, no managed load balancing or autoscaling. Local storage and bounded fixture load do not represent object storage or production throughput. Liveness/readiness are deliberately isolated from triggers outside the test environment.
