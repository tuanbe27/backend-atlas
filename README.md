# Backend Atlas

[![lab-queue-retry](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-queue-retry.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-queue-retry.yml)
[![lab-webhook](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-webhook.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-webhook.yml)
[![lab-redis-concurrency](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-redis-concurrency.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-redis-concurrency.yml)
[![lab-kafka-outbox](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-kafka-outbox.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-kafka-outbox.yml)
[![lab-safe-rollout](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-safe-rollout.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-safe-rollout.yml)
[![lab-docker-deploy](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-docker-deploy.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/lab-docker-deploy.yml)
[![api](https://github.com/tuanbe27/backend-atlas/actions/workflows/api.yml/badge.svg)](https://github.com/tuanbe27/backend-atlas/actions/workflows/api.yml)

Hands-on backend labs you can run and watch. Each lab ships with a working system, failure scenarios you can trigger, integration tests against real containers (Testcontainers), architecture decision records (ADRs), and documented production trade-offs. Implemented labs: **Queue & Retry** (NestJS + BullMQ / ElasticMQ-SQS + PostgreSQL + Redis: retry/backoff, DLQ/redrive, idempotency, worker crashes); **Shopify Webhook Pipeline** (NestJS + BullMQ + PostgreSQL + Redis: raw-body HMAC with secret rotation, a durable `webhook_inbox` before answering 200, delivery dedup, out-of-order guard, semantic projection hash diff, DLQ replay, and SSE traces); **Redis concurrency** (cache-aside, stampede control, fencing, and a token bucket); **Kafka + Outbox** (transactional outbox, key ordering, idempotent projection, DLT and compaction); and **Safe rollout** (stable feature flags, internal token provider, single-flight refresh, canary migration and rollback).

## Interactive replay

**https://atlas.tuanbe27.cv** walks through 11 failure scenarios from labs 1, 2 and 4, step by step. Every step replays a trace recorded by this repo's integration tests in CI: the trace event plus the PostgreSQL rows, run counters and, for lab 4, the Redis keys read right after it. Each step links to the exact test and commit that produced it. The explanations are written by hand; the data is not.

[![Lab 4 replay: Postgres rejects a write from an expired lock holder](docs/media/atlas-web.png)](https://atlas.tuanbe27.cv/labs/redis-concurrency/#l4-fencing/4)

The fixtures live in each lab's `trace-fixtures/` folder (for example [labs/redis-concurrency/trace-fixtures](labs/redis-concurrency/trace-fixtures/README.md)).

## Overview

```mermaid
flowchart TB
  subgraph Public["Public demo (VPS)"]
    Demo["apps/api<br/>GET /health, /info"]
  end

  subgraph Lab1["Lab 1 — Queue & Retry (local Docker Compose)"]
    API["Lab API :3001"]
    Redis[("Redis 7<br/>orders / orders-dlq")]
    Worker["lab1-worker"]
    PG[("PostgreSQL 16<br/>runs / orders / order_effects")]
    API -->|enqueue job| Redis
    Redis -->|lock / stalled / retry| Worker
    Worker -->|effect + status, one transaction| PG
    Worker -->|trace events| Redis
    Redis -->|trace channel| API
    API -->|SSE| Client["Browser / curl"]
  end

  subgraph Lab2["Lab 2 — Shopify Webhook Pipeline (local Docker Compose)"]
    Shop["Shopify / curl"] -->|POST signed raw body| WAPI["Webhook API :3002"]
    WAPI -->|verify HMAC, INSERT webhook_inbox| WPG[("PostgreSQL 16<br/>webhook_inbox / orders / effects")]
    WAPI -->|enqueue jobId runId__webhookId| WRedis[("Redis 7<br/>webhooks / webhooks-dlq")]
    WRedis -->|retry / DLQ| WWorker["lab2-worker"]
    WWorker -->|advisory lock, semantic diff| WPG
    WWorker -->|trace events| WRedis
    WAPI -->|SSE| Client
  end

  subgraph Lab4["Lab 4 — Redis concurrency (local Docker Compose)"]
    RAPI["Two API processes :3003"]
    RRedis[("Redis 7<br/>cache / lease / fence / bucket")]
    RPG[("PostgreSQL 16<br/>shop_orders / shop_sync_state")]
    RAPI -->|SET NX PX, Lua| RRedis
    RAPI -->|aggregate, fenced UPDATE| RPG
    RAPI -->|SSE| Client
  end

  subgraph Lab5["Lab 5 — Kafka + Outbox (local Docker Compose)"]
    KAPI["API :3005"] -->|order + event| KPG[("PostgreSQL 16 / outbox")]
    KPG --> KR[Relay]
    KR -->|orderId| KB[("Kafka / orders + order-state")]
    KB --> KP["Projector A + B"]
    KP -->|inbox + projection| KPG
    KP -->|poison| KDLT[("orders.dlt")]
  end

  subgraph Lab8["Lab 8 — Safe rollout (local simulation)"]
    SAPI["API :3008 / internal provider :3108"]
    SPG[("PostgreSQL 16: encrypted token state")]
    SFAKE["Fake Shopify (internal only)"]
    SAPI -->|flag audit / row lock / version| SPG
    SAPI -->|exchange / verify / refresh| SFAKE
    SAPI -->|SSE| Client
  end
```

## Labs

| # | Lab | Status | Focus |
|---|---|---|---|
| 1 | Queue & Retry | ✅ done | BullMQ, retry/backoff, DLQ + redrive, idempotency, crash/stalled |
| 2 | Webhook | ✅ done | raw-body HMAC + rotation, durable inbox, dedup, semantic diff, DLQ replay |
| 3 | RabbitMQ | planned | routing, ack/nack |
| 4 | [Redis concurrency](labs/redis-concurrency/README.md) | ✅ done | cache-aside, stampede, fencing, token bucket |
| 5 | [Kafka + Outbox](labs/kafka-outbox/README.md) | ✅ done | dual-write, key order, consumer groups, DLT, compaction |
| 6 | Reporting pipeline | planned | batch/aggregation |
| 7 | Elasticsearch | planned | indexing, search |
| 8 | [Safe rollout](labs/safe-rollout/README.md) | ✅ done | stable flags, HMAC provider, single-flight refresh, canary and rollback |
| 9 | [Docker deployment](labs/docker-deploy/README.md) | ✅ done | image size, signal delivery, readiness, volumes and network isolation |
| — | Tech Decisions | planned | trade-off notes |

Labs 1, 2, 4, 5 and 8 are implemented and tested. See the Redis lab’s [Giới hạn đã biết](labs/redis-concurrency/docs/failure-scenarios.md#giới-hạn-đã-biết).

## Public demo

The shared API is live at **https://api.tuanbe27.cv**:

```bash
curl -s https://api.tuanbe27.cv/health   # {"status":"ok"}
curl -s https://api.tuanbe27.cv/info     # name, commit, startedAt, node
```

Only the shared `apps/api` (health/info) is deployed. **Lab 1 is not exposed publicly**; run it locally with Docker Compose (below).

## Run lab 1 locally

Requirements: Docker. Node 24 and npm 11 are needed only to run the tests.

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue up -d --build
curl -s http://localhost:3001/health   # {"status":"ok"}
```

Create a run and an order, then watch the trace stream:

```bash
RUN=$(curl -s -X POST http://localhost:3001/runs | sed 's/.*"runId":"\([^"]*\)".*/\1/')
curl -s -X POST "http://localhost:3001/runs/$RUN/orders" \
  -H 'Content-Type: application/json' -d '{"orderId":"ok"}'
curl -N "http://localhost:3001/runs/$RUN/events"
```

All failure scenarios (transient retry, permanent → DLQ → redrive, duplicate jobs, crash-after-write) are in [labs/queue-retry/README.md](labs/queue-retry/README.md).

## Run lab 2 locally

Lab 2 uses its own ports (API `3002`, Postgres `5433`, Redis `6380`) so it can run next to lab 1.

```bash
docker compose -f labs/webhook/compose.yaml --profile webhook up -d --build
curl -s http://localhost:3002/health   # {"status":"ok"}
```

Create a run and send a signed webhook, then watch the trace stream:

```bash
RUN=$(curl -s -X POST http://localhost:3002/runs | sed 's/.*"runId":"\([^"]*\)".*/\1/')
BODY='{"id":101,"updated_at":"2026-05-01T10:00:00Z","note":"Giao Đống Đa"}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac lab2-secret-current -binary | base64)
curl -s -X POST "http://localhost:3002/runs/$RUN/webhooks/shopify" \
  -H 'Content-Type: application/json' \
  -H "X-Shopify-Hmac-Sha256: $SIG" \
  -H 'X-Shopify-Webhook-Id: wh-1' \
  -H 'X-Shopify-Topic: orders/updated' \
  -d "$BODY"
curl -s "http://localhost:3002/runs/$RUN/metrics"
curl -N "http://localhost:3002/runs/$RUN/events"
```

HMAC rejection, duplicate deliveries, `skipped_no_change`, `skipped_stale`, enqueue failure → sweeper, and DLQ replay are in [labs/webhook/README.md](labs/webhook/README.md).

## Run lab 4 locally

Lab 4 uses API `3003`, Postgres `5434` and Redis `6381`. Set `LAB_MODE=true` to enable the slow query and the crash/pause headers.

```bash
LAB_MODE=true docker compose -f labs/redis-concurrency/compose.yaml --profile redis up -d --build
bash labs/redis-concurrency/scripts/compose-smoke.sh
```

`curl` commands for cache-aside, stampede, fencing and the token bucket are in [labs/redis-concurrency/docs/failure-scenarios.md](labs/redis-concurrency/docs/failure-scenarios.md).

Run the integration tests of a lab (real Postgres + Redis via Testcontainers):

```bash
cd labs/queue-retry && npm ci && npm run build && npm test
cd labs/webhook     && npm ci && npm run build && npm test
cd labs/redis-concurrency && npm ci && npm run build && npm test
```

Stop and wipe lab data:

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue down -v
docker compose -f labs/webhook/compose.yaml --profile webhook down -v
docker compose -f labs/redis-concurrency/compose.yaml --profile redis down -v
```

## Run lab 5 locally

```bash
docker compose -f labs/kafka-outbox/compose.yaml --profile kafka up -d --build
bash labs/kafka-outbox/scripts/compose-smoke.sh
```

Use Node 24 and Docker: `cd labs/kafka-outbox && npm ci && npm run build && npm test`. See the [Kafka + Outbox README](labs/kafka-outbox/README.md) for the topic contract, six CI traces, and cleanup.

## Run lab 8 locally

Lab 8 is a simulation with no connection to real stores. It binds API 3008 and Postgres 5438 to host loopback; the HMAC provider and fake Shopify are internal only.

```bash
export TOKEN_ENC_KEY="$(openssl rand -base64 32)"
export PROVIDER_HMAC_SECRET="$(openssl rand -base64 32)"
docker compose -f labs/safe-rollout/compose.yaml --profile rollout up -d --build
bash labs/safe-rollout/scripts/compose-smoke.sh
docker compose -f labs/safe-rollout/compose.yaml --profile rollout down -v
```

With Docker available: `cd labs/safe-rollout && npm ci && npm run build && npm test`. See the [Safe rollout README](labs/safe-rollout/README.md) for the rollback runbook, tests and six trace fixtures in CI. Lab 8 is not in the web replay yet.

## Run lab 9 locally

API 3009 is loopback-only. Postgres is on a private Compose network with no published port.

```bash
docker compose -f labs/docker-deploy/compose.yaml up -d --build --wait
bash labs/docker-deploy/scripts/compose-smoke.sh
docker compose -f labs/docker-deploy/compose.yaml down -v
```

With Docker and Node 24: `cd labs/docker-deploy && npm ci && npm run build && npm test`.
See the [Docker deployment README](labs/docker-deploy/README.md) for the measured image and shutdown comparison.

## Known limitations

This repo is a learning lab, not a production template. Trade-offs and production gaps are documented per lab:

- Lab 1: [**Giới hạn đã biết**](labs/queue-retry/docs/failure-scenarios.md#giới-hạn-đã-biết) — best-effort dead-lettering in an event handler, non-durable trace events, idempotency that stops at the database boundary, a short `lockDuration`, and ElasticMQ being only a lab-compatible emulator (an ElasticMQ/SQS adapter is available via `QUEUE_DRIVER=sqs`).
- Lab 2: [**Giới hạn đã biết**](labs/webhook/docs/failure-scenarios.md#giới-hạn-đã-biết) — two different changes can share one `updated_at` timestamp, side effects outside Postgres are not protected, `webhook_inbox` grows without retention/partitioning, Shopify gives up after roughly 48 hours so a GraphQL `updated_at_min` reconciliation job is required, and unsigned requests touch Postgres in lab mode so `rejected_hmac` stays queryable per run.
- Lab 4: [**Giới hạn đã biết**](labs/redis-concurrency/docs/failure-scenarios.md#giới-hạn-đã-biết) — cache can remain stale until TTL, single-node Redis leases can be lost, fencing only protects writes that check the token, and lab counters still write to Postgres on cache hits.

- Lab 5: [**Giới hạn đã biết**](labs/kafka-outbox/docs/failure-scenarios.md#giới-hạn-đã-biết) — single KRaft broker, polling relay, manual redrive and asynchronous compaction.

- Lab 8: [**Giới hạn đã biết**](labs/safe-rollout/docs/failure-scenarios.md#giới-hạn-đã-biết) — fake Shopify, cache propagation delay, a row lock held over HTTP, no key rotation, and rollback that stops rather than reverses token conversion.

The Lab 1 and Lab 2 sections are written in Vietnamese with an English interview answer for each item.

## Demo GIF

![Lab 1 demo](docs/media/lab1.gif)

## Repository layout

- `apps/api` — shared API (health, info)
- `labs/queue-retry` — lab 1, runnable on its own (`compose.yaml`, `src/`, `docs/`)
- `labs/webhook` — lab 2, runnable on its own (`compose.yaml`, `src/`, `docs/`)
- `labs/redis-concurrency` — lab 4, runnable on its own (`compose.yaml`, `src/`, `docs/`)
- `labs/safe-rollout` — lab 8, runnable on its own (`compose.yaml`, `src/`, `docs/`)
- `content/` — step-by-step lesson scenarios
- `infra/` — Compose setup and deploy script for the VPS

## Deploy

Pushes to `main` that change `apps/api/` or `infra/` trigger GitHub Actions: build and type-check, build the Docker image, then deploy over SSH with a forced command (`infra/deploy/atlas-deploy.sh`). The script rebuilds the `api` service, waits for `/info` to report the new commit, and rolls back on failure. Required repo secrets: `VPS_HOST`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`.
