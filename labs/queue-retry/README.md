# Lab 1 — Queue & Retry (BullMQ)

Lab chạy thật cho chủ đề **Queue & Retry**: API → BullMQ → worker → Postgres.

## Invariant

> Với mỗi `(run_id, order_id)`, bảng `order_effects` có **tối đa 1 dòng**, dù job được giao bao nhiêu lần (retry, stalled, trùng, redrive).

Cơ chế: `UNIQUE(run_id, order_id)` + `INSERT ... ON CONFLICT DO NOTHING` + transaction.

## Chạy thử

Từ thư mục gốc repo:

**Bản BullMQ (mặc định):**

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue up -d --build
curl -s http://localhost:3001/health
# {"status":"ok"}
```

**Bản SQS qua ElasticMQ (`QUEUE_DRIVER=sqs`):**

> Lưu ý: ElasticMQ là **môi trường tương thích cho lab, không chứng minh toàn bộ hành vi AWS SQS**.

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue-sqs up -d --build
curl -s http://localhost:3001/health
# {"status":"ok"}
```

## Các kịch bản bằng curl

```bash
# 1. Luồng thành công
RUN=$(curl -s -X POST http://localhost:3001/runs | sed 's/.*"runId":"\([^"]*\)".*/\1/')
curl -s -X POST "http://localhost:3001/runs/$RUN/orders" -H 'Content-Type: application/json' -d '{"orderId":"ok"}'
curl -s "http://localhost:3001/runs/$RUN"

# 2. Lỗi tạm thời -> retry (2 lần lỗi, lần 3 thành công)
curl -s -X POST "http://localhost:3001/runs/$RUN/orders" -H 'Content-Type: application/json' -d '{"orderId":"t","failMode":"transient:2"}'

# 3. Lỗi liên tục -> DLQ -> redrive
curl -s -X POST "http://localhost:3001/runs/$RUN/orders" -H 'Content-Type: application/json' -d '{"orderId":"p","failMode":"permanent"}'
curl -s "http://localhost:3001/runs/$RUN/dlq"
curl -s -X POST "http://localhost:3001/runs/$RUN/dlq/redrive" -H 'Content-Type: application/json' -d '{"orderId":"p","failMode":"none"}'

# 6. BullMQ: Worker chết sau khi ghi (crash-after-write)
curl -s -X POST "http://localhost:3001/runs/$RUN/orders" -H 'Content-Type: application/json' -d '{"orderId":"c","failMode":"crash-after-write"}'

# 6b. SQS (ElasticMQ): Không gọi DeleteMessage sau khi ghi DB -> hết visibility timeout -> nhận lại
curl -s -X POST "http://localhost:3001/runs/$RUN/orders" -H 'Content-Type: application/json' -d '{"orderId":"sd","failMode":"skip-delete"}'

# Theo dõi event
curl -N "http://localhost:3001/runs/$RUN/events"
```

## Phát triển local

```bash
cd labs/queue-retry
npm ci
npm run build
npm test
```

Yêu cầu: Node 24, npm 11.

## Tài liệu

- [concepts.md](docs/concepts.md) — thuật ngữ BullMQ
- [architecture.md](docs/architecture.md) — luồng + sơ đồ trạng thái job
- [patterns.md](docs/patterns.md) — pattern & trade-off
- [failure-scenarios.md](docs/failure-scenarios.md) — 6 kịch bản lỗi
- [interview.md](docs/interview.md) — Q&A phỏng vấn
- [adr/0001-bullmq-first.md](docs/adr/0001-bullmq-first.md) — vì sao BullMQ trước
- [benchmark.md](docs/benchmark.md) — hướng dẫn đo đạc (số do người chạy điền)

## Xoá dữ liệu

```bash
docker compose -f labs/queue-retry/compose.yaml --profile queue down -v
# Hoặc nếu đang chạy bản SQS:
docker compose -f labs/queue-retry/compose.yaml --profile queue-sqs down -v
```

`-v` xoá cả volume Postgres (toàn bộ dữ liệu lab).
