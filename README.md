# Backend Atlas

Hands-on backend labs you can run and watch. Each topic ships with a working system, failure scenarios you can trigger, a step-by-step data-flow lesson, deep-dive notes, and interview Q&A. The first lab is a real **Queue & Retry** system (NestJS + BullMQ + PostgreSQL + Redis) covering retry/backoff, DLQ/redrive, idempotency, and worker crashes; the remaining labs are planned.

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
```

## Labs

| # | Lab | Status | Focus |
|---|---|---|---|
| 1 | Queue & Retry | ✅ done | BullMQ, retry/backoff, DLQ + redrive, idempotency, crash/stalled |
| 2 | Webhook | planned | verify, replay, idempotency |
| 3 | RabbitMQ | planned | routing, ack/nack |
| 4 | Redis concurrency | planned | locks, rate limits |
| 5 | Kafka + Outbox | planned | log vs queue, replay |
| 6 | Reporting pipeline | planned | batch/aggregation |
| 7 | Elasticsearch | planned | indexing, search |
| 8 | Safe rollout | planned | canary, rollback |
| 9 | Docker deployment | planned | images, compose, ops |
| — | Tech Decisions | planned | trade-off notes |

Only lab 1 is implemented and tested so far.

## Interview Q&A (16 topics)

Besides the runnable lab, [`content/interview/`](content/interview/README.md) contains structured interview notes and Q&A across 16 backend topics: **System Design**, **API Design (REST / GraphQL)**, **Database**, **Redis**, **Microservices Patterns**, **Design Patterns**, **Node.js / NestJS / Express / JS-TS**, **Shopify**, **AWS**, **Docker**, **Git & CI/CD**, **Security**, and **Behavioral**.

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

Run the integration tests (real Postgres + Redis via Testcontainers):

```bash
cd labs/queue-retry
npm ci
npm run build
npm test
```

Stop and wipe lab data:

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue down -v
```

## Known limitations

This repo is a learning lab, not a production template. Lab 1's trade-offs and production gaps are listed in [**Giới hạn đã biết**](labs/queue-retry/docs/failure-scenarios.md#giới-hạn-đã-biết) (written in Vietnamese, with an English interview answer for each item): best-effort dead-lettering in an event handler, non-durable trace events, idempotency that stops at the database boundary, a short `lockDuration`, and ElasticMQ being only a lab-compatible emulator that does not prove full AWS SQS behavior (an ElasticMQ/SQS adapter is available via `QUEUE_DRIVER=sqs`).

## Demo GIF

![Lab 1 demo](docs/media/lab1.gif)

## Repository layout

- `apps/api` — shared API (health, info)
- `labs/queue-retry` — lab 1, runnable on its own (`compose.yaml`, `src/`, `docs/`)
- `content/` — step-by-step lesson scenarios and [16-topic interview Q&A](content/interview/README.md)
- `infra/` — Compose setup and deploy script for the VPS

## Deploy

Pushes to `main` that change `apps/api/` or `infra/` trigger GitHub Actions: build and type-check, build the Docker image, then deploy over SSH with a forced command (`infra/deploy/atlas-deploy.sh`). The script rebuilds the `api` service, waits for `/info` to report the new commit, and rolls back on failure. Required repo secrets: `VPS_HOST`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`.
