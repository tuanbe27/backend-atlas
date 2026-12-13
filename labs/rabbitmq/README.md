# Lab 3: RabbitMQ notifications

Learning lab, not production experience. The API writes **simulated** notification effects to PostgreSQL. It does not call any external delivery provider.

```sh
cd labs/rabbitmq
docker compose --profile rabbitmq up -d --build --wait
bash scripts/compose-smoke.sh
docker compose --profile rabbitmq down -v
```

Use the last command only to reset this lab's data. Only API 3003 and PostgreSQL 5433 bind to host loopback; AMQP and management stay on the Compose network. Fault routes are unavailable by default. A Docker-enabled shell can run `npm ci && npm run build && npm test`.

- Publisher confirms are not delivery/side-effect confirmations; mandatory returns make routing failures visible.
- Inbox and side effect share a transaction; manual ack is after commit. A redelivery is expected on process death.
- TTL queues provide retry tiers and expired messages go back to the topic via DLX. Poison messages eventually reach parking.
- [Architecture and behavior](docs/failure-scenarios.md) · [Client and broker choice](docs/adr/0001-rabbitmq-and-amqplib.md) · [Routing trade-offs](docs/adr/0002-choose-rabbitmq-for-notifications.md) · [Inbox and retry](docs/adr/0003-inbox-and-retry.md)
