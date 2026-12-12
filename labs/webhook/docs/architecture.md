# Architecture — Shopify Webhook Pipeline

## Luồng dữ liệu

```mermaid
flowchart LR
    S[Shopify] -->|POST /runs/:id/webhooks/shopify| A[API]
    A -->|1. verify HMAC trên rawBody| A
    A -->|2. INSERT webhook_inbox ON CONFLICT DO NOTHING| DB[(Postgres)]
    A -->|3. chỉ sau khi ghi xong mới trả 200| S
    A -->|4. enqueue jobId runId__webhookId| Q[(Queue: webhooks)]
    Q --> W[Worker]
    W -->|advisory lock + transaction| DB
    W -->|hết attempts| DQ[(Queue: webhooks-dlq)]
    A -->|POST /sweeper/tick| DB
    A -->|POST /dlq/:webhookId/replay| DQ
    A -->|SSE trace| C[Browser / curl]
    W -->|trace events| R[(Redis pub/sub)]
    R --> A
```

Thành phần:

| Thành phần | Vai trò | Code |
|---|---|---|
| API (NestJS, `rawBody: true`) | verify HMAC, ghi inbox, enqueue, SSE, sweeper tick, DLQ replay | `src/api/` |
| Worker (BullMQ) | xử lý job, 4 lớp chống trùng, retry/DLQ | `src/worker/` |
| Inbox Sweeper | timer nền + endpoint `tick` đẩy bù dòng `pending` | `src/shared/inbox.ts` |
| Postgres | `runs`, `webhook_inbox`, `customer_support_orders`, `support_effects`, `run_metrics` | `migrations/001_init.sql` |
| Redis | BullMQ queue + trace pub/sub | — |

## Bốn lớp xử lý trùng (theo thứ tự)

1. **Delivery dedup (API)**: `UNIQUE (run_id, webhook_id)` + `INSERT ... ON CONFLICT DO NOTHING RETURNING id`. 10 request đồng thời cùng `X-Shopify-Webhook-Id` → 1 dòng inbox, 9 lần `duplicate_delivery`. Job id ổn định `${runId}__${webhookId}` cũng chặn enqueue trùng.
2. **Terminal-state guard (Worker)**: nếu `process_status` đã là `processed|skipped_no_change|skipped_stale|ignored_topic` thì thoát ngay — retry/redelivery không ghi lại.
3. **Out-of-order guard**: trong transaction có `pg_advisory_xact_lock(hashtext(run_id||order_id))`; nếu `incoming.updated_at < stored.source_updated_at` → `skipped_stale`.
4. **Semantic projection hash + idempotent side effect**: hash SHA-256 trên 6 trường CS theo thứ tự cố định; hash bằng nhau → `skipped_no_change` (chỉ nâng watermark); thật sự đổi → upsert đơn + `INSERT support_effects ... ON CONFLICT (run_id, webhook_id) DO NOTHING`.

## Trạng thái một webhook

```mermaid
stateDiagram-v2
    [*] --> pending: INSERT webhook_inbox (enqueue_status=pending)
    pending --> enqueued: queue.add OK
    pending --> pending: enqueue lỗi -> sweeper tick đẩy bù
    enqueued --> processing: worker nhận job
    processing --> retried: fail_mode transient-1 / permanent còn lượt
    retried --> processing: backoff exponential
    processing --> processed: có thay đổi thật
    processing --> skipped_no_change: hash không đổi
    processing --> skipped_stale: updated_at cũ hơn mốc đã lưu
    processing --> ignored_topic: topic không phải orders/create|updated
    processing --> dlq: hết RETRY_ATTEMPTS
    dlq --> processing: replay (xoá job cũ, reset pending)
```

## Trace events

`src/shared/trace.ts` publish lên kênh Redis `trace:<runId>`, API stream qua SSE:

`received`, `duplicate_delivery`, `enqueued`, `enqueue_failed`, `replayed_from_inbox`, `processing`, `processed`, `skipped_no_change`, `skipped_stale`, `ignored_topic`, `retried`, `dlq`, `dlq_replayed`.

Thứ tự giữa `enqueued` và `processing` **không được đảm bảo**: `queue.add()` ở phía API chỉ resolve sau khi job đã nằm trong Redis, nên worker (đặc biệt khi đang rảnh) có thể nhận job và publish `processing` trước khi API kịp publish `enqueued`. Client không nên suy ra trạng thái từ thứ tự hai event này; `processed` / `skipped_*` / `dlq` mới là mốc kết thúc.

## Metrics

10 counter lưu trong bảng `run_metrics` (Postgres, không phải Redis) để **API và Worker ở hai container khác nhau vẫn tăng đúng cùng một dòng**, và tăng trong cùng transaction với thay đổi trạng thái:

| Counter | Tăng ở đâu |
|---|---|
| `received` | API, sau khi `runId` tồn tại |
| `rejected_hmac` | API, HMAC sai/thiếu |
| `duplicate_delivery` | API, `INSERT` bị conflict |
| `skipped_stale` / `skipped_no_change` / `ignored_topic` / `processed` | Worker, trong transaction |
| `retried` | Worker, mỗi lần throw để retry |
| `dlq` | Worker, lần thử cuối |
| `replayed_from_inbox` | API sweeper (hoặc timer nền của worker) |

## Vì sao Postgres inbox thay vì enqueue Redis trực tiếp

Redis chỉ chứa queue (dữ liệu tạm). Nếu API đẩy job trực tiếp, một lần Redis lỗi hoặc API chết sau khi nhận webhook là webhook mất vĩnh viễn — Shopify chỉ gửi lại trong cửa sổ ngắn. Xem [ADR 0002](adr/0002-durable-inbox-before-200.md).

## Giới hạn đã biết

Xem mục cuối [failure-scenarios.md](./failure-scenarios.md#giới-hạn-đã-biết).
