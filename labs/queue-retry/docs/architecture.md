# Architecture — Queue & Retry (BullMQ)

## Luồng dữ liệu

```mermaid
flowchart LR
    C[Client] -->|POST /runs/:id/orders| A[API]
    A -->|enqueue| Q[(Queue: orders)]
    Q --> W[Worker]
    W -->|transaction| DB[(Postgres)]
    A -->|SSE trace| C
    W -->|trace events| R[(Redis pub/sub)]
    A -->|subscribe trace:runId| R
    W -->|hết attempts| DQ[(Queue: orders-dlq)]
    A -->|redrive| DQ
```

Thành phần:

| Thành phần | Vai trò | Code |
|---|---|---|
| API (NestJS) | Tạo run/order, enqueue, stream SSE, xử lý QueueEvents | `src/api/` |
| Worker (BullMQ) | Xử lý job, ghi DB trong transaction | `src/worker/` |
| Postgres | Lưu `runs`, `orders`, `order_effects`, `schema_migrations` | `migrations/001_init.sql` |
| Redis | Queue + lock/stalled + trace pub/sub | — |

## Trạng thái một job trong BullMQ

```mermaid
stateDiagram-v2
    [*] --> waiting: enqueue
    waiting --> active: worker nhận (giữ lock)
    active --> completed: xử lý xong
    active --> delayed: fail & còn attempts (backoff)
    delayed --> active: hết delay
    active --> failed: fail & hết attempts
    active --> waiting: lock hết hạn (stalled)
    failed --> waiting: redrive (job mới)
```

Ghi chú trạng thái:

- **waiting → active**: worker lấy job và giữ **lock** (`lockDuration`).
- **active → delayed**: job throw lỗi nhưng còn `attempts`; BullMQ lùi theo `backoff`.
- **active → failed**: hết `attempts`; chính worker đẩy job vào `orders-dlq` và đặt `orders.status='dead'` (API chỉ phát trace event từ QueueEvents).
- **active → waiting (stalled)**: worker chết không gia hạn lock; hết `lockDuration`, BullMQ đánh dấu **stalled** và đưa về `wait`.

## Sơ đồ trạng thái message trong SQS (ElasticMQ, `QUEUE_DRIVER=sqs`)

BullMQ và SQS là **hai mô hình khác nhau**: BullMQ dùng lock/stalled, còn SQS dùng **visibility timeout** + `DeleteMessage` + `RedrivePolicy`. ElasticMQ là **môi trường tương thích cho lab, không chứng minh toàn bộ hành vi AWS SQS**.

```mermaid
stateDiagram-v2
    [*] --> visible: SendMessage
    visible --> in_flight: ReceiveMessage (ẩn trong VisibilityTimeout)
    in_flight --> deleted: DeleteMessage (xử lý xong)
    in_flight --> visible: hết VisibilityTimeout mà chưa DeleteMessage
    in_flight --> dlq: hết VisibilityTimeout khi ApproximateReceiveCount >= maxReceiveCount
    dlq --> visible: redrive (SendMessage về queue gốc + DeleteMessage khỏi DLQ)
```

Ghi chú trạng thái SQS:

- **visible → in_flight**: worker gọi `ReceiveMessage`; message tạm ẩn trong khoảng `VisibilityTimeout` (5 s trong lab).
- **in_flight → deleted**: worker ghi DB xong phải chủ động gọi `DeleteMessage`.
- **in_flight → visible**: không gọi `DeleteMessage` (ví dụ fail hoặc kịch bản `skip-delete`) → hết `VisibilityTimeout`, message hiện lại và `ApproximateReceiveCount` tăng.
- **in_flight → dlq**: vượt `maxReceiveCount` (3 trong lab), ElasticMQ tự chuyển sang `orders-dlq` theo `RedrivePolicy` (không cần app tự đẩy DLQ như BullMQ).

## Trace events

Worker/API publish `TraceEvent` lên kênh Redis `trace:<runId>`; API stream qua SSE (`GET /runs/:runId/events`).

Danh sách event (xem `src/shared/trace.ts`):
`enqueued`, `started`, `retry_scheduled`, `effect_written`, `effect_duplicate_skipped`, `completed`, `failed`, `dead_lettered`, `redriven`, `stalled`, `worker_crashed`, `delete_skipped`.

## Bảo vệ demo public

- Rate limit 30 req/phút (`@nestjs/throttler`).
- Tối đa 20 order/run, 10 run active.
- Kill switch `LIVE_LAB_ENABLED=false` → endpoint ghi trả 503.
- Cleanup định kỳ xoá run hết hạn (xem `src/shared/cleanup.ts`).
- SSE giới hạn tổng/IP + idle timeout.

Xem chi tiết ở [failure-scenarios.md](./failure-scenarios.md).
