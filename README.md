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

## Deploy

Push to `main` (changes under `apps/api/` or `infra/`) → GitHub Actions builds and type-checks the API, builds the Docker image, then ships the commit to the VPS over SSH. The deploy key is locked to one forced command ([infra/deploy/atlas-deploy.sh](infra/deploy/atlas-deploy.sh)): unpack, rebuild the `api` service, wait until `/info` reports the new commit, and roll back to the previous image if it doesn't.

Repo secrets: `VPS_HOST`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`.

By hand on the server:

```sh
cd infra && COMMIT_SHA=$(git rev-parse HEAD) docker compose up -d --build
```
