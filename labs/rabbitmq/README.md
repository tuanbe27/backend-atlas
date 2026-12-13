# Lab 3: RabbitMQ notification delivery

**Learning lab (Học thêm), not production experience.** The consumer simulates email, SMS and outgoing webhook notifications with PostgreSQL inserts. No messages go to an external provider.

**Invariant:** for a given `(run_id, queue_name, message_id)`, at most one notification row commits. A consumer crash between the commit and the acknowledgement can trigger redelivery. The next attempt finds the inbox record, skips the insert and acknowledges the message. That does not guarantee exactly-once delivery to an external provider.

## Start and verify

From the repository root, use Docker Compose and Node 24. Stop Lab 4 first if it holds port 3003.

```sh
cd labs/rabbitmq
docker compose --profile rabbitmq up -d --build --wait
bash scripts/compose-smoke.sh
curl -fsS http://127.0.0.1:3003/health
```

Only the API publishes a host port, on loopback. AMQP, management and PostgreSQL stay inside Compose. The smoke test inspects the actual port bindings, then checks one routed message, a 422 return, empty work queues and disabled fault routes.

```sh
api=http://127.0.0.1:3003
run=$(curl -fsS -X POST "$api/runs" | node -pe "JSON.parse(require('fs').readFileSync(0,'utf8')).runId")
curl -fsS -X POST "$api/runs/$run/notify" -H 'Content-Type: application/json' \
  -d '{"routingKey":"order.created.email","payload":{"order":"example"}}'
curl -sS "$api/runs/$run/state"
curl -fsS "$api/metrics"
```

Open `curl -N "$api/runs/$run/trace"` in a second shell with those variables **before** sending a message to see SSE events. `/state` includes queue depth, outstanding deliveries, consumer counts, the parking queue, sent rows and metrics. Retry a 503 while the first management sample is pending. A parked item is acknowledged by the parking observer, so the current depth can be zero while the cumulative `parked` count is positive.

## Tests and traces

```sh
npm ci && npm run build && npm test
bash scripts/check-guards.sh
TRACE_EXPORT_DIR=$(mktemp -d) npm run trace:export
bash scripts/benchmark.sh  # requires the running Compose stack
```

Jest uses fresh Testcontainers, not the Compose data. `check-guards.sh` verifies that each opt-in negative control fails its intended test with the expected symptom. Without `LAB_MODE=true` the API does not register its fault route and the processes ignore these controls. The benchmark is illustrative, not a capacity claim. Export to a temporary directory to avoid overwriting committed CI traces.

- [Architecture](docs/architecture.md) and [failure scenarios, test commands and limitations](docs/failure-scenarios.md)
- [Benchmark](docs/benchmark.md) and [fixture provenance](trace-fixtures/README.md)
- Decisions: [client and broker](docs/adr/0001-rabbitmq-and-amqplib.md), [why RabbitMQ](docs/adr/0002-choose-rabbitmq-for-notifications.md), [inbox and retry](docs/adr/0003-inbox-and-retry.md)

## Stop

```sh
docker compose --profile rabbitmq down
# Only to discard this project's lab volumes:
docker compose --profile rabbitmq down -v
```
