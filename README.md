# Backend Atlas

[Replay 26 failure scenarios from Labs 1–8](https://atlas.tuanbe27.cv/) or run the TypeScript integration tests against real containers.

[![Lab 4: PostgreSQL rejects a late write after a Redis lease expires](docs/media/atlas-web.png)](https://atlas.tuanbe27.cv/labs/redis-concurrency/#l4-fencing/4)

**Examples:** [NestJS internals](examples/nestjs/README.md) — compile and run the examples on Node 24.

## What this proves

- **Worker recovery.** [A worker exits after commit](labs/queue-retry/src/worker-lifecycle.integration.test.ts#L174). A replacement handles the stalled BullMQ job without writing a second effect.
- **Webhook intake.** [Ten concurrent deliveries with the same ID](labs/webhook/src/webhook-pipeline.integration.test.ts#L334) produce one inbox row and one support effect.
- **Order projection.** [An older update arrives last](labs/webhook/src/webhook-pipeline.integration.test.ts#L427). It cannot turn a fulfilled order back into an unfulfilled one.
- **Concurrency.** [A paused writer outlives its Redis lease](labs/redis-concurrency/src/lock.integration.test.ts#L79). PostgreSQL rejects its stale fencing token.
- **Token refresh.** [Thirty requests across two API processes](labs/safe-rollout/src/refresh.integration.test.ts#L94) trigger a single refresh against a simulated provider.

## System designs

[Shopify webhook pipeline for 10,000 shops](docs/designs/webhook-pipeline.md)<br>
**10,000 shops is a design assumption**, not a production traffic claim.<br>
Follow a signed request from inbox commit to projection, then see which integration test covers each failure.<br>
The sizing model and the two local measurements are reported separately.

## Labs

| # | Runbook | What to try |
|---|---|---|
| 1 | [Queue & Retry](labs/queue-retry/README.md) | Kill a worker after a write, retry with backoff or redrive a dead letter. |
| 2 | [Shopify Webhook Pipeline](labs/webhook/README.md) | Sign the raw body, interrupt enqueue and recover the pending delivery. |
| 3 | [RabbitMQ](labs/rabbitmq/README.md) | Route notifications, redeliver after a crash and dead-letter a poison message. |
| 4 | [Redis concurrency](labs/redis-concurrency/README.md) | Reproduce a cache stampede, an expired lease or a rate-limit burst. |
| 5 | [Kafka + Outbox](labs/kafka-outbox/README.md) | Crash the relay after Kafka acknowledges a write, then check that replaying the event counts the sale only once. |
| 6 | [Reporting pipeline](labs/reporting/README.md) | Replay a duplicate, deliver an event after its hour is finalized, or skip messages and watch the backfill. |
| 7 | [Elasticsearch](labs/search/README.md) | Index from Kafka with external versions, search without Vietnamese diacritics and swap an alias. |
| 8 | [Safe rollout](labs/safe-rollout/README.md) | Migrate a canary group, race token refreshes and stop the rollout. |
| 9 | [Docker deployment](labs/docker-deploy/README.md) | Compare a naive and a multi-stage image: size, SIGTERM handling, readiness and network isolation. |
| 10 | [PostgreSQL Concurrency](labs/postgres-concurrency/README.md) | Force a lost update, read a real query plan and compare ordinary and concurrent index builds. |
| 11 | [Authorization & Tenant Isolation](labs/authz-tenancy/README.md) | Check tenant isolation, refund permissions, signed deliveries and outbound request policy. |
| 12 | [Attacks & Defenses](labs/attacks-defenses/README.md) | Check SQL and MongoDB input contracts, file handling, session boundaries, rate limits and response headers. |
| 13 | [Resilience](labs/resilience/README.md) | Propagate deadlines, cap retries, isolate upstreams and compare shedding with stale reads. |
| 14 | [MongoDB Change Streams](labs/change-streams/README.md) | Kill a projection worker between writes, replay overlapping snapshots and recover after real oplog rollover. |
| 15 | [Replication, Sharding & IDs](labs/replication-ids/README.md) | Observe replay fences, synchronous commits, key distribution and ID precision. |
| 16 | [Realtime Delivery](labs/realtime-delivery/README.md) | Resume SSE, fan out via Redis, bound slow sockets and serve conditional or partial responses. |
| 17 | [Ops Configurations](labs/ops-configs/README.md) | Compare Redis memory and persistence, PostgreSQL tuning, and Nginx proxy behavior. |
| 18 | [Scaling Out](labs/scale-out/README.md) | Compare sessions, shared limits, scheduled jobs and rolling deploys across real instances. |

## Run locally

For example, start Lab 1 with Docker Compose from the repository root:

```sh
docker compose -f labs/queue-retry/compose.yaml --profile queue up -d --build --wait
curl -fsS http://127.0.0.1:3001/health
docker compose -f labs/queue-retry/compose.yaml --profile queue down
```

For integration tests, use Node 24, npm 11 and a running Docker daemon:

```sh
cd labs/queue-retry
npm ci && npm run build && npm test
```

Each runbook above has the lab-specific setup, failure triggers and cleanup steps.

## Known limitations

- [Queue & Retry](labs/queue-retry/docs/failure-scenarios.md) protects database writes, not external payments or email. ElasticMQ is an emulator.
- [Webhooks](labs/webhook/docs/failure-scenarios.md) cannot order conflicting payloads with equal timestamps.
- [Redis](labs/redis-concurrency/docs/failure-scenarios.md) fencing only protects writes that check the token.
- [Kafka](labs/kafka-outbox/docs/failure-scenarios.md) runs a single broker, not a highly available cluster.
- [Safe rollout](labs/safe-rollout/docs/failure-scenarios.md) uses a fake Shopify service. Rollback stops new conversions rather than reversing existing ones.
- [Reporting](labs/reporting/docs/failure-scenarios.md) simulates BigQuery with a PostgreSQL schema and buckets revenue by UTC hour.
- [Docker](labs/docker-deploy/docs/failure-scenarios.md) measures Compose on a shared CI runner, without Kubernetes probes, image signing or CVE scanning.
- [Elasticsearch](labs/search/docs/failure-scenarios.md) runs one node without replicas. Vietnamese search folds diacritics but does not segment words.
- [RabbitMQ](labs/rabbitmq/docs/failure-scenarios.md) runs one node, so quorum queues are not replicated.

## Repository layout

- `labs/`: independent npm packages, Compose stacks, tests, decision records and recorded traces.
- `docs/designs/` and `docs/media/`: design walkthroughs and replay images.
- `apps/api/`: shared health and build information endpoints.
- `infra/`: Compose and deployment scripts for the shared API.

## Deploy

The [API workflow](.github/workflows/api.yml) deploys the shared API on qualifying pushes to `main`. It checks that `/info` reports the new commit. Lab workers and databases run locally, not on the public API.
