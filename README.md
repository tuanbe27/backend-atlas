# Backend Atlas

Backend labs you can run and watch: each topic has a working system, failure scenarios to trigger, a step-by-step data-flow view, deep-dive notes, and interview Q&A.

Built with Node.js / TypeScript (NestJS), Docker Compose, and per-lab infrastructure (BullMQ, SQS, RabbitMQ, Kafka, Redis, PostgreSQL/TimescaleDB, Elasticsearch, BigQuery).

- `apps/api` — shared API (health, info; trace stream later)
- `labs/` — one folder per lab, runnable on its own
- `content/` — topic notes, interview Q&A, incident notes
- `infra/` — Compose setup for the VPS

Plan: [ROADMAP.md](ROADMAP.md)

## Run locally

```sh
cd apps/api && npm ci && npm run build && npm start   # http://localhost:3000/health
```

## Run on the server

```sh
cd infra && COMMIT_SHA=$(git rev-parse HEAD) docker compose up -d --build
```
