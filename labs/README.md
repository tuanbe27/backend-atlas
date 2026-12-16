# Labs

Each lab lives in `labs/<name>/` with its own `compose.yaml` and `docs/`, and can run on its own.
See [ROADMAP.md](../ROADMAP.md#5b-labs--hệ-thống-chạy-thật-cho-các-chủ-đề--gộp-từ-plan-gpt) for the list and the per-lab checklist.

| # | Lab | Status |
|---|---|---|
| 1 | Queue & Retry (BullMQ, SQS) | done (BullMQ + ElasticMQ/SQS) |
| 2 | Webhook | done (raw-body HMAC + rotation, durable inbox, semantic diff, DLQ replay) |
| 3 | [RabbitMQ](rabbitmq/README.md) | done (routing, prefetch, DLX, publisher confirms) |
| 4 | [Redis concurrency](redis-concurrency/README.md) | done (cache-aside, stampede, fencing, token bucket) |
| 5 | [Kafka + Outbox](kafka-outbox/README.md) | done (outbox, key order, groups, DLT, compaction) |
| 6 | Reporting pipeline | planned |
| 7 | Elasticsearch | planned |
| 8 | [Safe rollout](safe-rollout/README.md) | done (stable flags, HMAC provider, single-flight refresh, canary/rollback) |
| 9 | Docker deployment | planned |
| 10 | [PostgreSQL Concurrency](postgres-concurrency/README.md) | PostgreSQL 16 integration tests: locking, isolation, plans and pool exhaustion |
| 11 | [Authorization & Tenant Isolation](authz-tenancy/README.md) | NestJS and PostgreSQL 16: identity, RLS, role gates and webhook receipts |
| 12 | [Attacks & Defenses](attacks-defenses/README.md) | NestJS 11, PostgreSQL 16 and MongoDB 7: twelve defensive contracts |
| 13 | [Resilience](resilience/README.md) | NestJS 11 and loopback HTTP: deadlines, retry budgets, breakers, bulkheads, shedding and fallback |
| 14 | [MongoDB Change Streams](change-streams/README.md) | MongoDB 7 replica set and PostgreSQL 16: checkpoint recovery, invalidation and full resync |
| 15 | [Replication, Sharding & IDs](replication-ids/README.md) | Observe replay fences, synchronous commits, key distribution and ID precision. |
| 16 | [Realtime Delivery](realtime-delivery/README.md) | Resume SSE, fan out via Redis, bound slow sockets and serve conditional or partial responses. |
| 17 | [Ops Configurations](ops-configs/README.md) | Compare Redis memory and persistence, PostgreSQL tuning, and Nginx proxy behavior. |
| 18 | [Scaling Out](scale-out/README.md) | NestJS instances behind a round-robin proxy with Redis 7, PostgreSQL 16 and equal CPU quotas for the capacity comparison. |
| — | Tech Decisions | planned |
