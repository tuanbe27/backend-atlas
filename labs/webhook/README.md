# Lab 2 — Shopify Webhook Pipeline

Lab chạy thật cho chủ đề **Webhook (kiểu Shopify)**: nhận webhook → verify HMAC trên raw body → **ghi bền vững `webhook_inbox`** → trả `200` → worker xử lý sau.

## Invariant

> Với mỗi `(run_id, webhook_id)` có **tối đa 1 dòng** trong `webhook_inbox` và **tối đa 1 dòng** trong `support_effects`, dù webhook được Shopify gửi lại bao nhiêu lần hay job bị retry/replay.
>
> Với `orders/updated`, chỉ ghi side effect khi **6 trường customer-support thực sự đổi** (`customer_email`, `financial_status`, `fulfillment_status`, `total_price`, `shipping_city`, `support_note`) **và** `updated_at` của payload không cũ hơn mốc đã lưu.

Cơ chế: `UNIQUE (run_id, webhook_id)` + `INSERT ... ON CONFLICT DO NOTHING`, khoá `pg_advisory_xact_lock` theo `(run_id, order_id)`, so sánh hash SHA-256 trên projection chuẩn hoá, và chặn sự kiện đến muộn bằng `source_updated_at`.

## Chạy thử

Từ thư mục gốc repo:

```bash
docker compose -f labs/webhook/compose.yaml --profile webhook up -d --build
curl -s http://localhost:3002/health
# {"status":"ok"}
```

Port của lab 2 được đẩy lên để chạy song song lab 1: API `3002`, Postgres `5433`, Redis `6380`.
Trong mạng compose, các service vẫn dùng port chuẩn (`postgres:5432`, `redis:6379`).

## Các kịch bản bằng curl

Webhook phải được ký bằng HMAC-SHA256 (base64) trên **đúng chuỗi raw body** gửi đi.

```bash
RUN=$(curl -s -X POST http://localhost:3002/runs | sed 's/.*"runId":"\([^"]*\)".*/\1/')
SECRET=lab2-secret-current
BODY='{"id":101,"updated_at":"2026-05-01T10:00:00Z","email":"giao@example.com","financial_status":"paid","fulfillment_status":null,"total_price":"99.00","shipping_address":{"city":"Hà Nội"},"note":null}'
SIG=$(printf '%s' "$BODY" | openssl dgst -sha256 -hmac "$SECRET" -binary | base64)

# 1. Luồng thành công: ghi inbox -> trả 200 -> worker xử lý
curl -s -X POST "http://localhost:3002/runs/$RUN/webhooks/shopify" \
  -H 'Content-Type: application/json' \
  -H "X-Shopify-Hmac-Sha256: $SIG" \
  -H 'X-Shopify-Webhook-Id: wh-1' \
  -H 'X-Shopify-Topic: orders/updated' \
  -H 'X-Shopify-Shop-Domain: demo.myshopify.com' \
  -d "$BODY"
# {"status":"accepted","webhookId":"wh-1","enqueued":true}

curl -s "http://localhost:3002/runs/$RUN/orders/101"
curl -s "http://localhost:3002/runs/$RUN/metrics"

# 2. Gửi lại cùng X-Shopify-Webhook-Id -> duplicate_delivery, không ghi lại
# 3. Sai chữ ký -> 401 (không có dòng nào trong webhook_inbox)
# 4. Đổi trường ngoài 6 trường CS -> skipped_no_change
# 5. updated_at cũ hơn mốc đã lưu -> skipped_stale
# 6. X-Lab-Fail-Mode: enqueue-error -> 200 nhưng enqueued:false, sau đó:
curl -s -X POST "http://localhost:3002/runs/$RUN/sweeper/tick"
# 7. X-Lab-Fail-Mode: transient-1 hoặc permanent -> retry / DLQ, rồi:
curl -s -X POST "http://localhost:3002/runs/$RUN/dlq/wh-1/replay" -H 'Content-Type: application/json' -d '{}'

# Theo dõi event
# Lưu ý: thứ tự enqueued/processing không đảm bảo — worker có thể nhận job
# trước khi queue.add() phía API resolve.
curl -N "http://localhost:3002/runs/$RUN/events"
```

## API

| Endpoint | Việc |
|---|---|
| `GET /health` | `{"status":"ok"}` |
| `POST /runs` | tạo run + dòng `run_metrics` = 0 |
| `POST /runs/:runId/webhooks/shopify` | nhận webhook Shopify |
| `POST /runs/:runId/sweeper/tick` | đẩy bù các dòng `enqueue_status='pending'` |
| `POST /runs/:runId/dlq/:webhookId/replay` | replay một webhook đang ở DLQ |
| `GET /runs/:runId/orders/:orderId` | snapshot đơn + `effectsCount` |
| `GET /runs/:runId/metrics` | 10 counter |
| `GET /runs/:runId/events` | SSE trace |

## Phát triển local

```bash
cd labs/webhook
npm ci
npm run build
npm test
```

Yêu cầu: Node 24, npm 11, Docker (integration test dùng Testcontainers Postgres 16 + Redis 7 thật).

`npm test` chạy bộ T1–T7 trong `src/webhook-pipeline.integration.test.ts`.

## Tài liệu

- [architecture.md](docs/architecture.md) — luồng dữ liệu, 4 lớp chống trùng, sơ đồ
- [failure-scenarios.md](docs/failure-scenarios.md) — 7 kịch bản + **Giới hạn đã biết**
- [adr/0001-shopify-hmac-and-replay.md](docs/adr/0001-shopify-hmac-and-replay.md) — Shopify ký raw body, vì sao không replay được như Stripe
- [adr/0002-durable-inbox-before-200.md](docs/adr/0002-durable-inbox-before-200.md) — vì sao ghi inbox trước khi trả `200`

## Xoá dữ liệu

```bash
docker compose -f labs/webhook/compose.yaml --profile webhook down -v
```

`-v` xoá cả volume Postgres (`lab2-pgdata`) và toàn bộ dữ liệu lab.
